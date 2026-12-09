// Arbor Sidebar sub-view: top Inbox attention triage section (blocked Needs-you cards + Done list).
// Extracted from main.js to keep every GPUI view module comfortably within the 800-line cap.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { resolveAccentSpineHex } from "./core/accent.js";
import {
  formatInboxBlockedTooltip,
  formatInboxDoneTooltip,
  inboxTrailingSlot,
} from "./core/attention.js";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { accentSwatch, programIcon } from "./overlays.js";
import { openSessionMenuOverlay } from "./session-menu-view.js";
import { statusPill } from "./sidebar-widgets.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();

// Blocked-card snippet rule geometry: 6px swatch + gap + half the 14px program icon, minus half the
// 2px rule, so the rule sits dead-center under the icon and `pl` puts the text flush with the title.
const INBOX_SWATCH_PX = 6;
const INBOX_ICON_PX = 14;
const SNIPPET_RULE_PX = 2;
const SNIPPET_RULE_INSET = INBOX_SWATCH_PX + SPACE.s3 + INBOX_ICON_PX / 2 - SNIPPET_RULE_PX / 2;

/** Hover state for Inbox rows: which row (by item key) shows its ✓ Mark as read action. */
export function createInboxHoverState() {
  return { hoveredKey: null };
}

export function renderSidebarInbox(
  t,
  vm,
  { controller, herdr = null, hoverState = createInboxHoverState(), locale: localeOpt = null },
) {
  const inbox = vm.inbox;
  if (!inbox?.visible) return null;
  const locale = localeOpt ?? vm.locale ?? controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);

  if (inbox.allClear) {
    return h_flex()
      .id("arbor-inbox-clear")
      .h(28)
      // Inbox padding + card padding: the ✓ lines up with the cards' accent swatches.
      .px(SPACE.s4 + SPACE.s3)
      .gap(SPACE.s3)
      .flex_none()
      .items_center()
      .bg(t.chrome)
      .child(svg("mods/workspace-chrome/circle-check.svg").size(12).flex_none().text_color(t.dim))
      .child(div().text_size(TYPE.sm).text_color(t.dim).child(inbox.emptyLabel));
  }

  const clearDoneButton = (id) =>
    div()
      .id(id)
      .flex_none()
      .px(SPACE.s3)
      .h(18)
      .rounded(RADIUS.sm)
      .flex()
      .items_center()
      .cursor_pointer()
      .text_size(TYPE.xs)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tr("inbox.clearTooltip"))
      .on_mouse_down("left", stop)
      .on_click((_e, clickCx) => {
        clickCx.stop_propagation();
        controller.dismissInboxDone(inbox.doneItems);
        clickCx.notify();
      })
      .child(tr("inbox.clear"));

  const trackHover = (key) => (hovered, hoverCx) => {
    const current = hoverState.hoveredKey;
    const next = hovered ? key : current === key ? null : current;
    if (next !== current) {
      hoverState.hoveredKey = next;
      hoverCx.notify();
    }
  };

  // Fixed 20px trailing slot: status pill at rest, ✓ Mark as read on hover (zero layout jitter).
  const trailingSlot = (item, slot) => {
    const box = div().size(20).flex_none().flex().items_center().justify_center();
    if (slot.kind !== "mark-read") {
      const pill = slot.kind === "status" ? statusPill(t, slot.status, locale) : null;
      return pill ? box.child(pill) : box;
    }
    return box
      .id(`arbor-inbox-read-${item.sessionKey}`)
      .rounded(RADIUS.sm)
      .cursor_pointer()
      .text_color(t.muted)
      .hover((s) => s.bg(item.focused ? t.hover : t.raised).text_color(t.foreground))
      .tooltip(tr("inbox.markReadTooltip"))
      .on_mouse_down("left", stop)
      .on_mouse_down("right", stop)
      .on_click((_e, clickCx) => {
        clickCx.stop_propagation();
        controller.markSessionRead(item);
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
    if (herdr) openSessionMenuOverlay(herdr, { ...item, key: item.sessionKey }, e.position, { origin: "inbox" });
  };

  return v_flex()
    .id("arbor-inbox")
    .flex_none()
    .px(SPACE.s4)
    .pb(SPACE.s3)
    .gap(SPACE.s1)
    .bg(t.chrome)
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .h(22)
        .px(SPACE.s3)
        .gap(SPACE.s3)
        .items_center()
        .child(div().text_size(TYPE.sm).font_medium().text_color(t.dim).child(tr("inbox.title")))
        .when(inbox.blockedCount > 0, (el) =>
          el.child(
            div()
              .px(SPACE.s2)
              .h(16)
              .rounded(RADIUS.pill)
              .bg(hexAlpha(t.blocked, "22"))
              .flex()
              .items_center()
              .justify_center()
              .text_size(TYPE.xs)
              .font_semibold()
              .text_color(t.blocked)
              .tooltip(tr.count("inbox.blockedCountTooltip", inbox.blockedCount))
              .child(String(inbox.blockedCount)),
          ),
        )
        .when(inbox.doneCount > 0, (el) =>
          el.child(
            div()
              .px(SPACE.s2)
              .h(16)
              .rounded(RADIUS.pill)
              .bg(hexAlpha(t.done, "22"))
              .flex()
              .items_center()
              .justify_center()
              .text_size(TYPE.xs)
              .font_semibold()
              .text_color(t.done)
              .tooltip(tr.count("inbox.doneCountTooltip", inbox.doneCount))
              .child(String(inbox.doneCount)),
          ),
        )
        .child(div().flex_1())
        .when(inbox.doneCount > 0 && inbox.blockedCount === 0, (el) =>
          el.child(clearDoneButton("arbor-inbox-clear-done-top")),
        ),
    )
    .children(
      inbox.blockedItems.map((item) =>
        v_flex()
          .id(`arbor-inbox-${item.sessionKey}`)
          .px(SPACE.s3)
          .py(SPACE.s2)
          .gap(SPACE.s1)
          .rounded(RADIUS.md)
          .cursor_pointer()
          .tooltip(formatInboxBlockedTooltip(item, locale))
          .when(item.focused, (el) => el.bg(t.selected))
          .when(!item.focused, (el) => el.hover((s) => s.bg(t.hover)))
          .on_mouse_down("left", stop)
          .on_mouse_down("right", openMenu(item))
          .on_hover(trackHover(item.key))
          .on_click(() => controller.focusInboxItem(item))
          .child(
            h_flex()
              .gap(SPACE.s3)
              .items_center()
              .child(accentSwatch(t, item.accentKey, { size: INBOX_SWATCH_PX }))
              .child(programIcon(item.program, INBOX_ICON_PX, item.focused ? t.foreground : t.muted))
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(TYPE.md)
                  .font_medium()
                  .text_color(t.foreground)
                  .child(item.title),
              )
              .child(trailingSlot(item, inboxTrailingSlot(item, { hovered: hoverState.hoveredKey === item.key }))),
          )
          .when(Boolean(item.snippet), (el) =>
            el.child(
              div()
                .ml(SNIPPET_RULE_INSET)
                .pl(SPACE.s6)
                .py(SPACE.s1)
                .border_l(SNIPPET_RULE_PX)
                .border_color(resolveAccentSpineHex(item.accentKey, t))
                .max_h(36)
                .overflow_hidden()
                .whitespace_normal()
                .line_height("16px")
                .text_size(TYPE.sm)
                .text_color(t.muted)
                .child(item.snippet),
            ),
          ),
      ),
    )
    .when(inbox.doneCount > 0 && inbox.blockedCount > 0, (el) =>
      el.child(
        h_flex()
          .h(20)
          .mt(SPACE.s1)
          .px(SPACE.s3)
          .items_center()
          .justify_between()
          .child(div().text_size(TYPE.xs).font_medium().text_color(t.dim).child(tr("common.status.done")))
          .child(clearDoneButton("arbor-inbox-clear-done")),
      ),
    )
    .children(
      inbox.doneItems.map((item) =>
        h_flex()
          .id(`arbor-inbox-done-${item.sessionKey}`)
          .h(26)
          .px(SPACE.s3)
          .gap(SPACE.s3)
          .flex_none()
          .items_center()
          .rounded(RADIUS.md)
          .cursor_pointer()
          .tooltip(formatInboxDoneTooltip(item, locale))
          .when(item.focused, (el) => el.bg(t.selected))
          .when(!item.focused, (el) => el.hover((s) => s.bg(t.hover)))
          .on_mouse_down("left", stop)
          .on_mouse_down("right", openMenu(item))
          .on_hover(trackHover(item.key))
          .on_click(() => controller.focusInboxItem(item))
          .child(accentSwatch(t, item.accentKey, { size: INBOX_SWATCH_PX }))
          .child(programIcon(item.program, INBOX_ICON_PX, item.focused ? t.foreground : t.muted))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(TYPE.md)
              .text_color(t.foreground)
              .child(item.title),
          )
          .child(trailingSlot(item, inboxTrailingSlot(item, { hovered: hoverState.hoveredKey === item.key }))),
      ),
    );
}
