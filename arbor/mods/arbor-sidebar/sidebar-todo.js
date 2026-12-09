// Arbor Sidebar sub-view: self-hiding personal To-Do follow-up queue positioned between the Inbox
// and the Workspace tree (ADR 0016). Extracted into its own module to keep every GPUI view well
// within the 800-line cap.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { DRAG_SHARED_KEY } from "./core/pane-drag.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";
import {
  TODO_ICON_PX,
  TODO_ROW_HEIGHT_PX,
  TODO_SWATCH_PX,
  TODO_TRAILING_SLOT_PX,
  formatTodoCountTooltip,
  formatTodoTooltip,
  todoTrailingSlot,
} from "./core/session-todo.js";
import { accentSwatch, programIcon } from "./overlays.js";
import { openSessionMenuOverlay } from "./session-menu-view.js";
import * as sidebarDrag from "./sidebar-drag.js";
import { statusPill } from "./sidebar-widgets.js";

const stop = (_e, cx) => cx.stop_propagation();

/** Hover state for To-Do rows: which row (by item key) reveals its ✓ remove action. */
export function createTodoHoverState() {
  return { hoveredKey: null };
}

function renderTodoDropPill(t, { id = null, armed = false, label }) {
  return h_flex()
    .when(Boolean(id), (el) => el.id(id))
    .min_h(TODO_ROW_HEIGHT_PX)
    .px(SPACE.s4)
    .py(SPACE.s2)
    .gap(SPACE.s3)
    .flex_none()
    .items_center()
    .rounded(RADIUS.md)
    .border_1()
    .text_size(TYPE.sm)
    .when(!armed, (el) => el.border_dashed().border_color(hexAlpha(t.accent, "88")).text_color(t.muted))
    .when(armed, (el) =>
      el.bg(hexAlpha(t.accent, "24")).border_color(t.accent).text_color(t.foreground).font_medium(),
    )
    .child(svg("mods/workspace-chrome/check.svg").size(12).flex_none().text_color(armed ? t.accent : t.muted))
    .child(div().flex_1().min_w(0).child(label));
}

export function renderSidebarTodoRemoveBanner(t, removeTarget, locale = DEFAULT_LOCALE) {
  if (!removeTarget?.visible) return null;
  const tr = createTranslator(locale);
  const armed = Boolean(removeTarget.armed);
  return renderTodoDropPill(t, {
    id: "arbor-sidebar-todo-remove-drop",
    armed,
    label: removeTarget.label || tr(armed ? "sidebar.drop.todoRemoveArmed" : "sidebar.drop.todoRemovePending"),
  })
    .mx(SPACE.s2)
    .mt(SPACE.s1)
    .mb(SPACE.s2);
}

export function renderSidebarTodo(
  t,
  vm,
  { view = null, controller, herdr = null, hoverState = createTodoHoverState(), locale: localeOpt = null, todoPreview = null },
) {
  const todo = vm.todo;
  const addTarget = todoPreview?.addTarget ?? { visible: false, armed: false, label: null };
  const hasItems = Boolean(todo?.visible && todo.items?.length > 0);
  if (!hasItems && !addTarget.visible) return null;
  const locale = localeOpt ?? vm.locale ?? controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const needsTopBorder = Boolean(vm.inbox?.visible && vm.inbox?.allClear);

  if (!hasItems) {
    const armed = Boolean(addTarget.armed);
    return v_flex()
      .id("arbor-todo-drop-strip")
      .flex_none()
      .px(SPACE.s4)
      .py(SPACE.s2)
      .bg(t.chrome)
      .when(needsTopBorder, (el) => el.border_t(1).border_color(t.border))
      .border_b(1)
      .border_color(t.border)
      .on_size_change((sz) => sidebarDrag.recordSidebarTodoBounds(view, sz))
      .on_mouse_move((e) => sidebarDrag.recordSidebarTodoBounds(view, e?.bounds))
      .child(
        renderTodoDropPill(t, {
          armed,
          label: addTarget.label || tr("sidebar.drop.todoAddPending"),
        }),
      );
  }

  // Suppress hover ✓ while ANY drag is active (sidebar-local OR cross-region Focus Dock/Pane drag).
  const draggingAny =
    sidebarDrag.isSidebarDragActive(view) ||
    Boolean(herdr?.shared?.(DRAG_SHARED_KEY)?.active) ||
    Boolean(addTarget.visible || todoPreview?.removeTarget?.visible);
  const addHighlighted = Boolean(addTarget.visible);
  const addArmed = Boolean(addTarget.visible && addTarget.armed);

  const trackHover = (key) => (hovered, hoverCx) => {
    const current = hoverState.hoveredKey;
    const next = hovered ? key : current === key ? null : current;
    if (next !== current) {
      hoverState.hoveredKey = next;
      hoverCx.notify();
    }
  };

  // Fixed 20px trailing slot: live Agent Status pill at rest, ✓ remove on hover (0px layout jitter).
  const trailingSlot = (item, slot) => {
    const box = div().size(TODO_TRAILING_SLOT_PX).flex_none().flex().items_center().justify_center();
    if (slot.kind !== "complete") {
      const pill = slot.kind === "status" ? statusPill(t, slot.status, locale) : null;
      return pill ? box.child(pill) : box;
    }
    return box
      .id(`arbor-todo-remove-${item.sessionKey}`)
      .rounded(RADIUS.sm)
      .cursor_pointer()
      .text_color(t.muted)
      .hover((s) => s.bg(item.focused ? t.hover : t.raised).text_color(t.foreground))
      .tooltip(tr("todo.removeTooltip"))
      .on_mouse_down("left", stop)
      .on_mouse_down("right", stop)
      .on_click((_e, clickCx) => {
        clickCx.stop_propagation();
        controller.removeFromTodo(item);
        hoverState.hoveredKey = null;
        clickCx.notify();
      })
      .child(svg("mods/workspace-chrome/check.svg").size(12).text_color(t.muted));
  };

  const openMenu = (item) => (e, rightCx) => {
    rightCx.stop_propagation();
    if (hoverState.hoveredKey !== null) {
      hoverState.hoveredKey = null;
      rightCx.notify();
    }
    if (herdr) openSessionMenuOverlay(herdr, item, e.position, { origin: "todo" });
  };

  return v_flex()
    .id("arbor-todo")
    .flex_none()
    .px(SPACE.s4)
    .pt(SPACE.s1)
    .pb(SPACE.s3)
    .bg(t.chrome)
    .when(needsTopBorder, (el) => el.border_t(1).border_color(t.border))
    .border_b(1)
    .border_color(t.border)
    .on_size_change((sz) => sidebarDrag.recordSidebarTodoBounds(view, sz))
    .on_mouse_move((e) => sidebarDrag.recordSidebarTodoBounds(view, e?.bounds))
    .child(
      v_flex()
        .gap(SPACE.s1)
        .rounded(RADIUS.md)
        .border_1()
        .when(!addHighlighted, (el) => el.border_color(t.chrome))
        .when(addHighlighted && !addArmed, (el) =>
          el.border_dashed().border_color(hexAlpha(t.accent, "88")),
        )
        .when(addArmed, (el) => el.bg(hexAlpha(t.accent, "24")).border_color(t.accent))
        .child(
          h_flex()
            .h(22)
            .px(SPACE.s3)
            .gap(SPACE.s3)
            .items_center()
            .child(div().text_size(TYPE.sm).font_medium().text_color(t.dim).child(tr("todo.title")))
            .child(
              div()
                .px(SPACE.s2)
                .h(16)
                .rounded(RADIUS.pill)
                .bg(hexAlpha(t.accent, "22"))
                .flex()
                .items_center()
                .justify_center()
                .text_size(TYPE.xs)
                .font_semibold()
                .text_color(t.accent)
                .tooltip(formatTodoCountTooltip(todo.count, locale))
                .child(String(todo.count)),
            )
            .when(addHighlighted && Boolean(addTarget.label), (el) =>
              el.child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(TYPE.xs)
                  .text_color(addArmed ? t.accent : t.muted)
                  .when(addArmed, (s) => s.font_medium())
                  .child(addTarget.label),
              ),
            ),
        )
        .children(
          todo.items.map((item) => {
            const rowBase = h_flex()
              .id(`arbor-todo-${item.sessionKey}`)
              .h(TODO_ROW_HEIGHT_PX)
              .px(SPACE.s3)
              .gap(SPACE.s3)
              .flex_none()
              .items_center()
              .rounded(RADIUS.md)
              .cursor_pointer()
              .tooltip(formatTodoTooltip(item, locale))
              .when(item.focused, (el) => el.bg(t.selected))
              .when(!item.focused, (el) => el.hover((s) => s.bg(t.hover)))
              .on_hover(trackHover(item.key))
              .child(accentSwatch(t, item.accentKey, { size: TODO_SWATCH_PX }))
              .child(programIcon(item.program, TODO_ICON_PX, item.focused ? t.foreground : t.muted))
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(TYPE.md)
                  .text_color(t.foreground)
                  .child(item.title),
              )
              .child(
                trailingSlot(
                  item,
                  todoTrailingSlot(item, { hovered: !draggingAny && hoverState.hoveredKey === item.key }),
                ),
              );
            if (!view) {
              return rowBase
                .on_mouse_down("left", stop)
                .on_mouse_down("right", openMenu(item))
                .on_click(() => controller.focusSession(item));
            }
            return sidebarDrag.attachSidebarRowDrag(
              rowBase,
              view,
              item.key,
              item,
              () => controller.focusSession(item),
              { onRightDown: openMenu(item) },
            );
          }),
        ),
    );
}
