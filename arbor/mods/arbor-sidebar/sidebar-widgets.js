// Small shared GPUI primitives for Arbor Sidebar rows and footer chrome.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { isAttentionStatus, statusToken } from "./core/agent-status.js";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

export { hexAlpha };

const stop = (_e, cx) => cx.stop_propagation();

// Clears the macOS traffic lights in a windowed (non-fullscreen) Herdr window. Layout contract.
const MAC_TRAFFIC_LIGHT_INSET_PX = 76;

export function statusPill(t, status, locale = DEFAULT_LOCALE) {
  const tr = createTranslator(locale);
  if (!isAttentionStatus(status)) return null;
  const color = t[statusToken(status)];
  if (status === "blocked") {
    return div()
      .size(15)
      .flex_none()
      .rounded(RADIUS.sm)
      .bg(hexAlpha(color, "24"))
      .text_size(TYPE.xs)
      .font_bold()
      .text_color(color)
      .flex()
      .items_center()
      .justify_center()
      .tooltip(tr("common.status.blocked"))
      .child("!");
  }
  if (status === "working") {
    return div()
      .size(14)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .tooltip(tr("common.status.working"))
      .child(
        svg("mods/workspace-chrome/spinner.svg")
          .size(12)
          .flex_none()
          .text_color(color)
          .spin(900),
      );
  }
  if (status === "done") {
    return div()
      .size(7)
      .rounded(RADIUS.pill)
      .flex_none()
      .bg(color)
      .tooltip(tr("common.status.done"));
  }
  return null;
}

export function renderSidebarHeader(t, win, { onSearch, onAddFolder, onToggleSidebar, locale = DEFAULT_LOCALE }) {
  const tr = createTranslator(locale);
  const headerButton = (id, iconName, tooltip, onClick) =>
    div()
      .id(id)
      .size(26)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(RADIUS.md)
      .cursor_pointer()
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tooltip)
      .on_mouse_down("left", stop)
      .on_mouse_down("right", stop)
      .on_click(onClick)
      .child(svg(`mods/workspace-chrome/${iconName}.svg`).size(14));

  const macInset = win?.platform === "macos" && !win?.fullscreen;
  return h_flex()
    .id("arbor-header")
    .h(40)
    .flex_none()
    .pl(macInset ? MAC_TRAFFIC_LIGHT_INSET_PX : SPACE.s6)
    .pr(SPACE.s4)
    .gap(SPACE.s2)
    .items_center()
    .bg(t.chrome)
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(TYPE.md)
        .font_semibold()
        .text_color(t.foreground)
        .child("Arbor"),
    )
    .child(headerButton("arbor-search", "search", tr("sidebar.header.quickSwitcher"), onSearch))
    .child(headerButton("arbor-add-folder", "folder-plus", tr("sidebar.header.openAddProject"), onAddFolder))
    .child(headerButton("arbor-toggle-sidebar", "sidebar", tr("sidebar.header.collapseSidebar"), onToggleSidebar));
}

export function renderSidebarFooter(
  t,
  { onHerdrSettings, onArborSettings, onAddMachine, locale = DEFAULT_LOCALE },
) {
  const tr = createTranslator(locale);
  const footerBtn = (id, icon, label, dim, tooltip, onClick) => {
    const iconPath = icon.includes("/") ? icon : `mods/workspace-chrome/${icon}.svg`;
    return h_flex()
      .id(id)
      .h(26)
      .px(SPACE.s3)
      .gap(SPACE.s2)
      .flex_none()
      .items_center()
      .rounded(RADIUS.md)
      .cursor_pointer()
      .text_size(TYPE.md)
      .text_color(dim ? t.dim : t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tooltip)
      .on_mouse_down("left", stop)
      .on_click(onClick)
      .child(svg(iconPath).size(13).flex_none())
      .child(label);
  };

  return h_flex()
    .id("arbor-footer")
    .h(36)
    .flex_none()
    .px(SPACE.s4)
    .gap(SPACE.s2)
    .items_center()
    .justify_between()
    .bg(t.chrome)
    .border_t(1)
    .border_color(t.border)
    .child(
      h_flex()
        .gap(SPACE.s1)
        .items_center()
        .child(
          footerBtn(
            "arbor-herdr-settings",
            "settings",
            tr("sidebar.footer.settings"),
            false,
            tr("sidebar.footer.herdrSettingsTooltip"),
            onHerdrSettings,
          ),
        )
        .child(
          footerBtn(
            "arbor-settings-btn",
            "mods/arbor-sidebar/sliders.svg",
            "Arbor",
            false,
            tr("sidebar.footer.arborSettingsTooltip"),
            onArborSettings,
          ),
        ),
    )
    .child(
      footerBtn(
        "arbor-add-machine",
        "plus",
        tr("sidebar.footer.machine"),
        true,
        tr("sidebar.footer.addMachineTooltip"),
        onAddMachine,
      ),
    );
}
