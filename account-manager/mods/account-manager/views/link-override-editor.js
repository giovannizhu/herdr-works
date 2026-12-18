// Link override editor: a window-layer Popup anchored to a Link card's
// "Tiers" chip. Pick a tier, then a gateway model from Magpie's model list;
// the choice is stored by herdr-accounts as a Link Override. Magpie's own
// files are never touched.

import { div } from "gpui-kit";
import { h_flex, v_flex, Popup } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { POPUP_KEY_CONTEXT, PANEL_ACTIONS, hexAlpha } from "../core/view-helpers.js";
import { renderGhostChip, renderSpinner } from "./primitives.js";

const DEFAULT_TR = createTranslator("en");

const EDITOR_W = 296;
const EDITOR_H = 384;

function renderTierChip(t, tier, busy, actions) {
  return h_flex()
    .id(`am-link-editor-tier-${tier.key}`)
    .h(24)
    .px(8)
    .gap(4)
    .flex_none()
    .items_center()
    .rounded(5)
    .text_size(11)
    .whitespace_nowrap()
    .border_1()
    .border_color(tier.selected ? t.accent : t.border)
    .text_color(tier.selected ? t.foreground : t.muted)
    .when(tier.selected, (el) => el.bg(t.selected).font_medium())
    .when(!tier.selected && !busy, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => actions.selectLinkEditorTier(tier.key, cx)),
    )
    .child(tier.tier)
    .when(tier.overridden, (el) => el.child(div().size(5).rounded(3).bg(t.accent)));
}

function renderCurrentRow(t, editor, mono, busy, actions, tr = DEFAULT_TR) {
  const cur = editor.current;
  if (!cur) return null;
  const state = cur.overridden
    ? tr("linkEditor.state.overridden")
    : cur.model
      ? tr("linkEditor.state.followsPreset")
      : tr("linkEditor.state.agentDefault");
  return v_flex()
    .id("am-link-editor-current")
    .gap(2)
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(11.5)
            .text_color(cur.model ? t.foreground : t.dim)
            .when(Boolean(mono), (el) => el.font_family(mono))
            .child(cur.model || tr("linkEditor.notSet")),
        )
        .when(cur.overridden, (el) =>
          el.child(
            renderGhostChip(t, {
              id: "am-link-editor-reset",
              label: tr("linkEditor.followPreset"),
              enabled: !busy,
              tooltip: tr("linkEditor.followPresetTooltip", { tier: cur.tier }),
              onClick: (cx) => actions.resetLinkEditorTier(cx),
            }),
          ),
        ),
    )
    .child(div().text_size(10.5).text_color(cur.overridden ? t.accent : t.dim).child(state));
}

function renderModelRow(t, model, mono, busy, actions) {
  const showId = model.label !== model.model;
  return h_flex()
    .id(`am-link-model-${model.model}`)
    .min_h(26)
    .px(6)
    .py(2)
    .gap(6)
    .items_center()
    .rounded(5)
    .when(model.current, (el) => el.bg(t.selected))
    .when(!model.current && !busy, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => actions.pickLinkEditorModel(model.model, cx)),
    )
    .child(div().w(10).flex_none().text_size(11).text_color(t.accent).child(model.current ? "✓" : ""))
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .child(div().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(model.label))
        .when(showId, (el) =>
          el.child(
            div()
              .min_w(0)
              .truncate()
              .text_size(10.5)
              .text_color(t.dim)
              .when(Boolean(mono), (m) => m.font_family(mono))
              .child(model.model),
          ),
        ),
    );
}

function renderModelList(t, editor, mono, busy, actions, tr = DEFAULT_TR) {
  const m = editor.models;
  if (m.state === "loading") {
    return h_flex()
      .id("am-link-editor-loading")
      .py(8)
      .gap(6)
      .items_center()
      .child(renderSpinner(t.muted))
      .child(div().text_size(11.5).text_color(t.dim).child(tr("linkEditor.loadingModels")));
  }
  if (m.state === "error" || m.state === "empty") {
    const text = m.state === "error" ? tr.msg(m.message) : tr("linkEditor.noModels");
    return div().id("am-link-editor-empty").py(8).whitespace_normal().text_size(11.5).text_color(t.dim).child(text);
  }
  const rows = [];
  for (const group of m.groups) {
    if (group.name) {
      rows.push(
        div()
          .id(`am-link-group-${group.name}`)
          .pt(6)
          .pb(2)
          .px(6)
          .text_size(10.5)
          .font_medium()
          .text_color(t.dim)
          .truncate()
          .child(group.name),
      );
    }
    for (const model of group.models) rows.push(renderModelRow(t, model, mono, busy, actions));
  }
  return v_flex().gap(1).children(rows);
}

function renderEditorCard(t, editor, mono, busy, actions, tr = DEFAULT_TR, linkEditorFocus = null) {
  const current = renderCurrentRow(t, editor, mono, busy, actions, tr);
  return v_flex()
    .id("am-link-editor")
    .mt(4)
    .w(EDITOR_W)
    .h(EDITOR_H)
    .min_h(0)
    .p(8)
    .gap(8)
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .shadow_md()
    .text_color(t.foreground)
    .key_context(POPUP_KEY_CONTEXT)
    .when(Boolean(linkEditorFocus), (el) => el.track_focus(linkEditorFocus))
    .on_action(PANEL_ACTIONS.escapePopup, (_e, cx) => actions.handleEscape(cx))
    .on_key_down((e, cx) => {
      if (e.key === "escape") actions.handleEscape(cx);
    })
    .on_mouse_down_out((_e, cx) => actions.closeLinkEditor(cx, { fromCapture: true }))
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(12)
            .font_semibold()
            .child(tr("linkEditor.title", { title: editor.title })),
        )
        .when(editor.overrideCount > 0, (el) =>
          el.child(
            renderGhostChip(t, {
              id: "am-link-editor-reset-all",
              label: tr("linkEditor.clearAll"),
              enabled: !busy,
              tooltip: tr("linkEditor.clearAllTooltip"),
              onClick: (cx) => actions.resetLinkEditorAll(cx),
            }),
          ),
        )
        .child(
          renderGhostChip(t, {
            id: "am-link-editor-close",
            label: tr("linkEditor.done"),
            onClick: (cx) => actions.closeLinkEditor(cx),
          }),
        ),
    )
    .child(h_flex().flex_wrap().gap(4).children(editor.tiers.map((tier) => renderTierChip(t, tier, busy, actions))))
    .when(Boolean(current), (el) => el.child(current))
    .when(editor.models.fallback, (el) =>
      el.child(
        div()
          .px(6)
          .py(4)
          .rounded(5)
          .bg(hexAlpha(t.muted, "14"))
          .whitespace_normal()
          .text_size(10.5)
          .text_color(t.muted)
          .child(tr("linkEditor.fallbackNotice")),
      ),
    )
    .child(
      v_flex()
        .id("am-link-editor-models")
        .flex_1()
        .min_h(0)
        .overflow_y_scrollbar()
        .border_t(1)
        .border_color(t.border)
        .pt(4)
        .child(renderModelList(t, editor, mono, busy, actions, tr)),
    );
}

// Wraps a card's "Tiers" chip in the Popup that hosts its editor.
export function renderLinkEditorPopup(
  t,
  { card, trigger, editor, mono, busy, actions, tr = DEFAULT_TR, linkEditorFocus = null },
) {
  const open = Boolean(editor && editor.accountId === card.id);
  return Popup.new(`am-link-editor-popup-${card.id}`, trigger)
    .flex_none()
    .anchor("top_right")
    .when(open, (el) => el.content(renderEditorCard(t, editor, mono, busy, actions, tr, linkEditorFocus)));
}
