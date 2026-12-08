// Arbor Settings -> Shortcuts tab sub-view (`<= 800` lines).
// Compact 2-column keyboard & gesture reference localized through `createTranslator(locale)`.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { createTranslator } from "./core/i18n.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

function renderKbd(t, label) {
  return div()
    .flex_none()
    .h(20)
    .px(SPACE.s3)
    .rounded(RADIUS.sm)
    .flex()
    .items_center()
    .justify_center()
    .bg(t.raised)
    .border(1)
    .border_color(t.border)
    .text_size(TYPE.xs)
    .text_color(t.foreground)
    .child(label);
}

function renderShortcutCard(t, { id, title, rows }) {
  return v_flex()
    .id(id)
    .flex_1()
    .min_w(0)
    .p(SPACE.s6)
    .gap(SPACE.s3)
    .rounded(RADIUS.lg)
    .bg(t.chrome)
    .border(1)
    .border_color(t.border)
    .child(
      div()
        .text_size(TYPE.xs)
        .font_semibold()
        .text_color(t.dim)
        .child(title),
    )
    .children(
      rows.map((row) =>
        h_flex()
          .id(row.id)
          .items_center()
          .justify_between()
          .gap(SPACE.s4)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .text_size(TYPE.sm)
              .line_height("16px")
              .text_color(t.muted)
              .whitespace_normal()
              .child(row.label),
          )
          .child(renderKbd(t, row.keys)),
      ),
    );
}

export function renderShortcutsTabBody({ theme: t, controller, snapshot }) {
  const settings = controller.registry.getSettings();
  const tr = createTranslator(settings.locale);
  const mac = (snapshot?.window?.platform ?? "macos") === "macos";
  const mod = mac ? "⌘" : "Ctrl+";
  const alt = mac ? "⌥" : "Alt+";

  const navigation = {
    id: "arbor-shortcuts-navigation",
    title: tr("settings.shortcuts.group.navigation"),
    rows: [
      {
        id: "arbor-sc-nav-bf",
        label: tr("settings.shortcuts.item.navBackForward"),
        keys: mac ? "⌘[ / ⌘]" : "Alt+← / →",
      },
      {
        id: "arbor-sc-mru",
        label: tr("settings.shortcuts.item.mruSwitcher"),
        keys: mac ? "^Tab" : "Ctrl+Tab",
      },
      {
        id: "arbor-sc-prev",
        label: tr("settings.shortcuts.item.prevSession"),
        keys: mac ? "^⇧Tab" : "Ctrl+Shift+Tab",
      },
      {
        id: "arbor-sc-paths",
        label: tr("settings.shortcuts.item.browsePaths"),
        keys: "/ · ~/",
      },
      {
        id: "arbor-sc-tab",
        label: tr("settings.shortcuts.item.folderTab"),
        keys: mac ? "Tab / ⇧Tab" : "Tab / Shift+Tab",
      },
    ],
  };

  const peek = {
    id: "arbor-shortcuts-peek",
    title: tr("settings.shortcuts.group.peek"),
    rows: [
      {
        id: "arbor-sc-peek-approve",
        label: tr("settings.shortcuts.item.peekApproveReject"),
        keys: "↵ / Esc",
      },
      {
        id: "arbor-sc-peek-send",
        label: tr("settings.shortcuts.item.peekSend"),
        keys: "↵",
      },
      {
        id: "arbor-sc-peek-close",
        label: tr("settings.shortcuts.item.peekClose"),
        keys: `${mod}W`,
      },
      {
        id: "arbor-sc-peek-focus",
        label: tr("settings.shortcuts.item.peekFocus"),
        keys: tr("settings.shortcuts.key.headerButton"),
      },
    ],
  };

  const sidebarPanes = {
    id: "arbor-shortcuts-sidebar-panes",
    title: tr("settings.shortcuts.group.sidebarPanes"),
    rows: [
      {
        id: "arbor-sc-quick-agent",
        label: tr("settings.shortcuts.item.quickAgent"),
        keys: tr("settings.shortcuts.key.clickPlus", { mod }),
      },
      {
        id: "arbor-sc-quick-term",
        label: tr("settings.shortcuts.item.quickTerminal"),
        keys: tr("settings.shortcuts.key.clickPlus", { mod: alt }),
      },
      {
        id: "arbor-sc-rename",
        label: tr("settings.shortcuts.item.renameRow"),
        keys: tr("settings.shortcuts.key.doubleClick"),
      },
      {
        id: "arbor-sc-drag-pane",
        label: tr("settings.shortcuts.item.dragPane"),
        keys: tr("settings.shortcuts.key.dragHeader"),
      },
    ],
  };

  const dialogs = {
    id: "arbor-shortcuts-dialogs",
    title: tr("settings.shortcuts.group.dialogs"),
    rows: [
      {
        id: "arbor-sc-esc",
        label: tr("settings.shortcuts.item.closeDialog"),
        keys: "Esc",
      },
      {
        id: "arbor-sc-land-agent",
        label: tr("settings.shortcuts.item.landAgent"),
        keys: "↵",
      },
      {
        id: "arbor-sc-land-term",
        label: tr("settings.shortcuts.item.landTerminal"),
        keys: `${alt}↵`,
      },
      {
        id: "arbor-sc-land-sidebar",
        label: tr("settings.shortcuts.item.landSidebar"),
        keys: `${mod}↵`,
      },
    ],
  };

  return v_flex()
    .id("arbor-settings-shortcuts-tab")
    .gap(SPACE.s6)
    .child(
      div()
        .text_size(TYPE.sm)
        .line_height("16px")
        .text_color(t.muted)
        .whitespace_normal()
        .child(tr("settings.shortcuts.subtitle")),
    )
    .child(
      h_flex()
        .gap(SPACE.s4)
        .items_stretch()
        .child(renderShortcutCard(t, navigation))
        .child(renderShortcutCard(t, peek)),
    )
    .child(
      h_flex()
        .gap(SPACE.s4)
        .items_stretch()
        .child(renderShortcutCard(t, sidebarPanes))
        .child(renderShortcutCard(t, dialogs)),
    );
}
