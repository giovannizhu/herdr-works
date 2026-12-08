// Arbor Quick Switcher / Folder Navigator sub-view: row renderers, empty/error states,
// inline New Folder bar, and Landing Action footer. Extracted from switcher-dialog.js
// so every GPUI view module stays comfortably under the 800-line cap.

import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { resolveAccentHex } from "./core/accent.js";
import { hexAlpha } from "./core/color.js";
import { statusPill } from "./sidebar-widgets.js";
import {
  buildSwitcherDisplayEntries,
  formatTruncationNotice,
  resolveLandingButtons,
  resolveLandingKey,
  showInlineCreateFolderRow,
} from "./core/navigator-model.js";
import { RADIUS, SPACE, TYPE, disabledInk } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();
const ICON = (name) => `mods/workspace-chrome/${name}.svg`;

function itemIcon(t, item) {
  const program = item.programInfo;
  if (item.kind === "session" && program?.icon) {
    return program.tint
      ? svg(program.icon).size(14).flex_none().text_color(t.muted)
      : image(program.icon).w(14).h(14).flex_none();
  }
  const name = item.kind === "session" ? "terminal" : item.kind === "branch-group" ? "git-branch" : "folder";
  return svg(ICON(name)).size(14).flex_none().text_color(t.muted);
}

function trackedBadge(t, tr, badge) {
  if (!badge) return null;
  return div()
    .flex_none()
    .px(SPACE.s3)
    .h(17)
    .rounded(RADIUS.sm)
    .flex()
    .items_center()
    .border(1)
    .border_color(t.border)
    .text_size(TYPE.xs)
    .font_medium()
    .text_color(badge === "active" ? t.foreground : t.dim)
    .child(badge === "active" ? tr("navigator.badge.active") : tr("navigator.badge.dormant"));
}

function rowShell(t, id, selected) {
  return h_flex()
    .id(id)
    .flex_none()
    .px(SPACE.s4)
    .gap(SPACE.s4)
    .rounded(RADIUS.md)
    .items_center()
    .cursor_pointer()
    .when(selected, (el) => el.bg(t.selected ?? t.hover))
    .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
    .on_mouse_down("left", stop);
}

function renderSwitcherRow(t, tr, sw, controller, view, item, index, onLandSelected) {
  const selected = index === view.selected;
  const icon = itemIcon(t, item);
  const secondary =
    item.kind === "session" ? `${item.workspaceName} · ${item.displayPath ?? ""}` : (item.displayPath ?? "");
  const label = item.untitled
    ? tr("switcher.item.defaultSession")
    : item.label || tr("switcher.item.untitled");
  return rowShell(t, `arbor-switcher-item-${index}`, selected)
    .h(38)
    .on_click((e, cx) => {
      sw.nav.select(index);
      onLandSelected(
        sw,
        controller,
        resolveLandingKey({ key: "enter", modifiers: e?.modifiers ?? {} }, sw.platform),
        cx,
        index,
      );
    })
    .child(
      div()
        .w(3)
        .h(20)
        .rounded(RADIUS.pill)
        .flex_none()
        .bg(resolveAccentHex(item.accentKey, t))
        .when(item.dormant, (el) => el.opacity(0.45)),
    )
    .child(icon)
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .child(
          div()
            .truncate()
            .text_size(TYPE.md)
            .text_color(item.dormant ? t.muted : t.foreground)
            .child(label),
        )
        .child(div().truncate().text_size(TYPE.sm).text_color(t.dim).child(secondary)),
    )
    .when(Boolean(item.branch) && item.kind !== "branch-group", (el) =>
      el.child(div().flex_none().max_w(140).truncate().text_size(TYPE.sm).text_color(t.dim).child(`⎇ ${item.branch}`)),
    )
    .when(view.multiMachine && Boolean(item.machine), (el) =>
      el.child(
        h_flex()
          .flex_none()
          .h(18)
          .px(SPACE.s3)
          .gap(SPACE.s2)
          .items_center()
          .rounded(RADIUS.sm)
          .bg(hexAlpha(t.border, "60"))
          .text_size(TYPE.xs)
          .text_color(t.muted)
          .child(svg(ICON("server")).size(10).flex_none())
          .child(item.machine),
      ),
    )
    .when(item.pinned, (el) => el.child(svg(ICON("pin")).size(11).flex_none().text_color(t.dim)))
    .when(item.dormant, (el) => el.child(trackedBadge(t, tr, "dormant")))
    .when(!item.dormant && Boolean(item.status) && item.status !== "idle", (el) =>
      el.child(statusPill(t, item.status, tr.locale)),
    );
}

function renderFolderRow(t, tr, sw, overlayState, view, row, index, onSettle) {
  const selected = index === view.selected;
  const current = row.kind === "current";
  return rowShell(t, `arbor-switcher-folder-${index}`, selected)
    .h(30)
    .tooltip(current ? row.absPath : tr("navigator.folder.openTooltip", { name: row.name }))
    .on_click((_e, cx) => {
      if (current) {
        sw.nav.select(index);
        cx.notify();
        return;
      }
      onSettle(sw, sw.nav.navigateTo(row.path), cx, overlayState);
      sw.input.focus();
    })
    .child(
      svg(ICON("folder"))
        .size(13)
        .flex_none()
        .text_color(current ? t.foreground : t.muted),
    )
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(TYPE.md)
        .text_color(row.hidden ? t.dim : t.foreground)
        .when(current, (el) => el.font_medium())
        .child(current ? tr("navigator.folder.thisFolder", { name: row.name }) : row.name),
    )
    .when(Boolean(row.badge), (el) => el.child(trackedBadge(t, tr, row.badge)))
    .when(!current, (el) => el.child(svg(ICON("chevron-right")).size(10).flex_none().text_color(t.dim)));
}

function renderEmpty(t, text) {
  return div()
    .px(SPACE.s6)
    .py(SPACE.s8)
    .text_size(TYPE.md)
    .line_height("16px")
    .whitespace_normal()
    .text_color(t.dim)
    .child(text);
}

function renderSwitcherSectionHeader(t, entry, isFirst) {
  return div()
    .id(`arbor-switcher-section-${entry.section}`)
    .flex_none()
    .px(SPACE.s4)
    .pt(isFirst ? SPACE.s1 : SPACE.s4)
    .pb(SPACE.s1)
    .text_size(TYPE.xs)
    .font_semibold()
    .text_color(entry.urgent ? t.blocked : t.dim)
    .child(entry.label);
}

function renderCreateFolderRow(t, tr, sw, controller, overlayState, onOpenNewFolder) {
  return h_flex()
    .id("arbor-switcher-new-folder-open")
    .h(30)
    .flex_none()
    .px(SPACE.s4)
    .gap(SPACE.s4)
    .rounded(RADIUS.md)
    .items_center()
    .cursor_pointer()
    .text_color(t.accent)
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => onOpenNewFolder?.(sw, controller, overlayState, cx))
    .child(svg(ICON("folder-plus")).size(13).flex_none().text_color(t.accent))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(TYPE.md)
        .font_medium()
        .child(tr("navigator.action.newFolder")),
    );
}

export function renderBody(t, tr, sw, controller, overlayState, view, { onLandSelected, onSettle, onOpenNewFolder }) {
  const body = v_flex()
    .id("arbor-switcher-body")
    .flex_1()
    .min_h(0)
    .px(SPACE.s4)
    .py(SPACE.s3)
    .gap(SPACE.s1)
    .overflow_y_scrollbar()
    .when(Boolean(overlayState?.scrollHandle), (el) => el.track_scroll(overlayState.scrollHandle));
  if (view.mode === "switcher") {
    if (view.results.length === 0) {
      return body.child(renderEmpty(t, tr("switcher.empty.noMatches")));
    }
    const entries = buildSwitcherDisplayEntries(view.results, view.input, tr.locale);
    return body.children(
      entries.map((entry, idx) =>
        entry.kind === "header"
          ? renderSwitcherSectionHeader(t, entry, idx === 0)
          : renderSwitcherRow(t, tr, sw, controller, view, entry.item, entry.itemIndex, onLandSelected),
      ),
    );
  }
  if (view.listing.status === "error") {
    return body.child(renderEmpty(t, view.listing.error ?? tr("navigator.error.listFailedFallback")));
  }
  const rows = [];
  if (showInlineCreateFolderRow(view)) {
    rows.push(renderCreateFolderRow(t, tr, sw, controller, overlayState, onOpenNewFolder));
  }
  if (view.rows.length === 0) {
    rows.push(renderEmpty(t, tr("navigator.empty.listing")));
    return body.children(rows);
  }
  rows.push(...view.rows.map((row, i) => renderFolderRow(t, tr, sw, overlayState, view, row, i, onSettle)));
  if (view.listing.truncated) {
    rows.push(renderEmpty(t, view.listing.truncationNotice ?? formatTruncationNotice(tr.locale)));
  }
  return body.children(rows);
}

export function footerButton(t, id, label, hint, primary, onClick, { disabled = false } = {}) {
  return h_flex()
    .id(id)
    .h(26)
    .px(SPACE.s4)
    .gap(SPACE.s3)
    .flex_none()
    .items_center()
    .rounded(RADIUS.md)
    .border(1)
    .text_size(TYPE.md)
    .border_color(primary ? t.accent : t.border)
    .bg(primary ? (t.selected ?? t.raised) : t.raised)
    .text_color(disabled ? disabledInk(t) : t.foreground)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
    .on_mouse_down("left", stop)
    .on_click((e, cx) => {
      if (!disabled) onClick(e, cx);
    })
    .child(label)
    .when(Boolean(hint), (el) => el.child(div().text_size(TYPE.xs).text_color(disabled ? disabledInk(t) : t.dim).child(hint)));
}

export function renderNewFolderBar(t, tr, sw, overlayState, view, { onCreateFolder }) {
  const nf = view.newFolder;
  return v_flex()
    .id("arbor-switcher-new-folder")
    .flex_none()
    .mx(SPACE.s6)
    .mb(SPACE.s3)
    .gap(SPACE.s2)
    .child(
      h_flex()
        .h(32)
        .px(SPACE.s4)
        .gap(SPACE.s4)
        .items_center()
        .rounded(RADIUS.lg)
        .border(1)
        .border_color(t.accent)
        .bg(t.background)
        .child(svg(ICON("folder-plus")).size(13).flex_none().text_color(t.dim))
        .child(div().flex_none().text_size(TYPE.sm).text_color(t.dim).child(`${view.dir}/`))
        .child(Input.new(sw.folderInput).flex_1().min_w(0).h_full().text_size(TYPE.md).text_color(t.foreground))
        .child(
          footerButton(
            t,
            "arbor-switcher-new-folder-create",
            nf.busy ? tr("navigator.newFolder.creating") : tr("navigator.newFolder.create"),
            "↵",
            true,
            (_e, cx) => onCreateFolder(sw, cx, overlayState),
          ),
        )
        .child(
          footerButton(t, "arbor-switcher-new-folder-cancel", tr("navigator.newFolder.cancel"), null, false, (_e, cx) => {
            sw.nav.openNewFolder(false);
            sw.input.focus();
            cx.notify();
          }),
        ),
    )
    .when(Boolean(nf.error), (el) =>
      el.child(
        div()
          .px(SPACE.s2)
          .text_size(TYPE.sm)
          .line_height("16px")
          .whitespace_normal()
          .text_color(t.muted)
          .child(nf.error),
      ),
    );
}

export function renderFooter(
  t,
  tr,
  sw,
  controller,
  overlayState,
  view,
  { onLandSelected },
) {
  const mac = sw.platform === "macos";
  const hints = { agent: "↵", terminal: mac ? "⌥↵" : "Alt+↵", sidebar: mac ? "⌘↵" : "Ctrl+↵" };
  const disabled = !view.target || view.landing;
  const buttons = view.landingButtons ?? resolveLandingButtons(view, tr.locale);
  const footerHint = view.mode === "navigator" ? tr("navigator.footer.hint") : tr("switcher.footer.hint");
  return h_flex()
    .id("arbor-switcher-footer")
    .flex_none()
    .h(44)
    .px(SPACE.s6)
    .gap(SPACE.s3)
    .items_center()
    .border_t(1)
    .border_color(t.border)
    .bg(t.chrome)
    .child(div().flex_shrink_1().min_w(0).truncate().text_size(TYPE.sm).text_color(t.dim).child(footerHint))
    .child(div().flex_1())
    .children(
      buttons.map((b, i) =>
        footerButton(
          t,
          `arbor-switcher-land-${b.action}`,
          b.label,
          hints[b.action],
          i === 0,
          (_e, cx) => onLandSelected(sw, controller, b.action, cx),
          { disabled },
        ),
      ),
    );
}
