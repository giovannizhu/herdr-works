// API Endpoint Account surfaces:
// - card facts row (models summary + key reference) and card action row
//   (Set key… / Set Default, New Tab, Sync, Edit, Remove)
// - "+ API endpoint…" trigger under the New profile bar
// - create / edit form in a window-layer Popup with an explicit pixel height
//   and a scrollable body. The form has no key field: a stored key is typed
//   into the Set key terminal, never into the mod.

import { div } from "gpui-kit";
import { h_flex, v_flex, Input, Popup } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { ENDPOINT_EFFORTS } from "../core/endpoint.js";
import { TIERS, tierFieldLabel, tierPlaceholder } from "../core/tiers.js";
import { ENDPOINT_FORM_CREATE_ANCHOR } from "../core/panel-session.js";
import { POPUP_KEY_CONTEXT, PANEL_ACTIONS, hexAlpha } from "../core/view-helpers.js";
import { renderPrimaryButton, renderGhostChip } from "./primitives.js";

const DEFAULT_TR = createTranslator("en");

const FORM_W = 304;
const FORM_H = 452;
const HEADER_H = 38;
const FOOTER_H = 44;

const ENDPOINT_LABEL_FIELDS = new Set(["id", "displayName", "baseUrl", "keyEnv"]);
const ENDPOINT_PLACEHOLDER_FIELDS = new Set(["id", "displayName", "keyEnv"]);

export function endpointFieldPlaceholder(field, tr = DEFAULT_TR) {
  if (field.startsWith("model.")) {
    const tier = TIERS.find((t) => `model.${t.key}` === field);
    return tier ? tierPlaceholder(tier.key, tr) : "";
  }
  if (field === "baseUrl") return "https://gateway.example.com";
  return ENDPOINT_PLACEHOLDER_FIELDS.has(field) ? tr(`endpoint.placeholder.${field}`) : "";
}

// --- card ------------------------------------------------------------------

export function renderEndpointFacts(t, card, mono) {
  const ep = card.endpoint;
  return h_flex()
    .gap(8)
    .items_center()
    .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(11).text_color(t.dim).child(ep.modelsLine))
    .child(
      div()
        .flex_none()
        .text_size(11)
        .text_color(ep.needsKey ? t.ansi3 : t.muted)
        .child(ep.keyLine),
    );
}

export function renderEndpointCardActions(t, card, busy, actions, removeEl, ctx) {
  const tr = ctx?.tr ?? DEFAULT_TR;
  const a = card.actions;
  const primary = a.setKey.primary
    ? renderPrimaryButton(t, {
        id: `am-setkey-${card.id}`,
        label: a.setKey.label,
        enabled: !busy && !a.setKey.pending,
        pending: a.setKey.pending,
        onClick: (cx) => actions.startSetEndpointKey(card.id, cx),
      })
    : a.setDefault.visible
      ? renderPrimaryButton(t, {
          id: `am-use-${card.id}`,
          label: tr("action.setDefault"),
          enabled: !busy,
          onClick: (cx) => actions.useAccount(card.id, cx),
        })
      : null;

  const secondary = [];
  if (a.newTab.visible) {
    secondary.push(
      renderGhostChip(t, {
        id: `am-newtab-${card.id}`,
        label: tr("action.newTab"),
        enabled: !busy,
        tooltip: tr("action.newTabTooltip", { account: card.id }),
        onClick: (cx) => actions.launchNewTab(card.id, cx),
      }),
    );
  }
  if (a.sync.visible) {
    secondary.push(
      renderGhostChip(t, {
        id: `am-sync-${card.id}`,
        label: tr("action.sync"),
        enabled: !busy,
        tooltip: tr("action.syncTooltip", { account: card.id }),
        onClick: (cx) => actions.syncProfile(card.id, cx),
      }),
    );
  }
  secondary.push(renderEditTrigger(t, card, busy, actions, ctx));
  if (removeEl) secondary.push(removeEl);

  return h_flex()
    .pt(2)
    .flex_wrap()
    .gap(4)
    .items_center()
    .when(Boolean(primary), (el) => el.child(primary))
    .when(Boolean(primary), (el) => el.child(div().flex_1().min_w(0)))
    .children(secondary);
}

function renderEditTrigger(t, card, busy, actions, ctx) {
  const tr = ctx?.tr ?? DEFAULT_TR;
  const anchor = `am-endpoint-edit-${card.id}`;
  const form = ctx.endpointForm;
  const open = form.open && form.anchorId === anchor;
  const trigger = renderGhostChip(t, {
    id: `${anchor}-btn`,
    label: tr("action.edit"),
    enabled: !busy && !form.open,
    tooltip: tr("endpoint.editTooltip", { account: card.id }),
    onClick: (cx) => actions.openEndpointForm("edit", card, cx),
  });
  return Popup.new(anchor, trigger)
    .flex_none()
    .anchor("bottom_right")
    .when(open, (el) => el.content(renderEndpointForm(t, { ...ctx, card })));
}

// --- create trigger --------------------------------------------------------

export function renderEndpointCreateRow(
  t,
  { endpointForm, busy, actions, endpointInputs, endpointFormFocus = null, mono, tr = DEFAULT_TR },
) {
  const form = endpointForm;
  const open = form.open && form.anchorId === ENDPOINT_FORM_CREATE_ANCHOR;
  const trigger = div()
    .id(`${ENDPOINT_FORM_CREATE_ANCHOR}-btn`)
    .h(24)
    .flex()
    .items_center()
    .text_size(11.5)
    .font_medium()
    .text_color(open ? t.foreground : t.muted)
    .when(!busy && !form.open, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => actions.openEndpointForm("create", null, cx)),
    )
    .child(tr("endpoint.addButton"));
  return h_flex()
    .id("am-endpoint-create-row")
    .child(
      Popup.new(ENDPOINT_FORM_CREATE_ANCHOR, trigger)
        .flex_none()
        .anchor("bottom_left")
        .when(open, (el) =>
          el.content(
            renderEndpointForm(t, { endpointForm, actions, endpointInputs, endpointFormFocus, mono, card: null, tr }),
          ),
        ),
    );
}

// --- form ------------------------------------------------------------------

function renderInput(t, inputs, field, error) {
  return Input.new(inputs[field])
    .w_full()
    .h(26)
    .px(8)
    .rounded(5)
    .border_1()
    .border_color(error ? t.ansi1 : t.input)
    .bg(t.surface)
    .text_size(12)
    .text_color(t.foreground);
}

function renderError(t, text) {
  return div().whitespace_normal().text_size(10.5).text_color(t.ansi1).child(text);
}

function renderField(t, inputs, field, errors, tr = DEFAULT_TR) {
  const label = ENDPOINT_LABEL_FIELDS.has(field) ? tr(`endpoint.field.${field}`) : field;
  const error = errors[field] ? tr.msg(errors[field]) : "";
  return v_flex()
    .gap(3)
    .child(div().text_size(11).text_color(t.muted).child(label))
    .child(renderInput(t, inputs, field, error))
    .when(Boolean(error), (el) => el.child(renderError(t, error)));
}

function renderModelRow(t, inputs, tier, errors, tr = DEFAULT_TR) {
  const field = `model.${tier.key}`;
  const label = tierFieldLabel(tier.key, tr);
  const error = errors[field] ? tr.msg(errors[field]) : "";
  return v_flex()
    .gap(2)
    .child(
      h_flex()
        .gap(8)
        .items_center()
        .child(div().w(84).flex_none().truncate().tooltip(label).text_size(11).text_color(t.muted).child(label))
        .child(div().flex_1().min_w(0).child(renderInput(t, inputs, field, error))),
    )
    .when(Boolean(error), (el) => el.child(renderError(t, error)));
}

function renderSegment(t, { id, options, value, onPick }) {
  return h_flex()
    .id(id)
    .flex_wrap()
    .gap_x(4)
    .gap_y(4)
    .children(
      options.map((opt) => {
        const selected = opt.value === value;
        return div()
          .id(`${id}-${opt.value || "default"}`)
          .h(22)
          .px(7)
          .flex()
          .items_center()
          .rounded(4)
          .border_1()
          .border_color(selected ? t.accent : t.border)
          .bg(selected ? hexAlpha(t.accent, "1f") : t.surface)
          .text_size(11)
          .text_color(selected ? t.foreground : t.muted)
          .cursor_pointer()
          .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => onPick(opt.value, cx))
          .child(opt.label);
      }),
    );
}

function sectionLabel(t, text) {
  return div().pt(4).text_size(10.5).font_medium().text_color(t.dim).child(text.toUpperCase());
}

function renderEndpointForm(
  t,
  { endpointForm, actions, endpointInputs: inputs, endpointFormFocus = null, card, tr = DEFAULT_TR },
) {
  const form = endpointForm;
  const errors = form.errors ?? {};
  const formError = errors._form ? tr.msg(errors._form) : "";
  const isEdit = form.mode === "edit";
  const title = isEdit ? tr("endpoint.form.titleEdit", { account: form.accountId }) : tr("endpoint.form.titleNew");
  const storedKeyReady = card?.endpoint?.keySource === "stored" && card.endpoint.keyState === "stored";

  const body = v_flex()
    .id("am-endpoint-form-body")
    .flex_1()
    .min_h(0)
    .overflow_y_scrollbar()
    .px(12)
    .py(10)
    .gap(9)
    .when(!isEdit, (el) => el.child(renderField(t, inputs, "id", errors, tr)))
    .child(renderField(t, inputs, "displayName", errors, tr))
    .child(renderField(t, inputs, "baseUrl", errors, tr))
    .child(sectionLabel(t, tr("endpoint.form.sectionModels")))
    .children(TIERS.map((tier) => renderModelRow(t, inputs, tier, errors, tr)))
    .child(sectionLabel(t, tr("endpoint.form.sectionEffort")))
    .child(
      renderSegment(t, {
        id: "am-endpoint-effort",
        value: form.effort,
        options: ENDPOINT_EFFORTS.map((e) => ({ value: e, label: e || tr("endpoint.form.effortDefault") })),
        onPick: (v, cx) => actions.setEndpointEffort(v, cx),
      }),
    )
    .child(sectionLabel(t, tr("endpoint.form.sectionKey")))
    .child(
      renderSegment(t, {
        id: "am-endpoint-keysource",
        value: form.keySource,
        options: [
          { value: "stored", label: tr("endpoint.form.keyStored") },
          { value: "env", label: tr("endpoint.form.keyEnv") },
        ],
        onPick: (v, cx) => actions.setEndpointKeySource(v, cx),
      }),
    )
    .when(form.keySource === "env", (el) =>
      el
        .child(renderField(t, inputs, "keyEnv", errors, tr))
        .child(
          div()
            .whitespace_normal()
            .text_size(10.5)
            .text_color(t.dim)
            .child(tr("endpoint.form.keyEnvHelper")),
        ),
    )
    .when(form.keySource === "stored", (el) =>
      el
        .child(
          div()
            .whitespace_normal()
            .text_size(10.5)
            .text_color(t.dim)
            .child(storedKeyReady ? tr("endpoint.form.keyStoredReady") : tr("endpoint.form.keyStoredPending")),
        )
        .when(storedKeyReady, (inner) =>
          inner.child(
            h_flex().child(
              renderGhostChip(t, {
                id: "am-endpoint-replace-key",
                label: tr("action.replaceKey"),
                enabled: !form.submitting,
                tooltip: tr("endpoint.form.replaceKeyTooltip"),
                onClick: (cx) => {
                  actions.closeEndpointForm(cx);
                  actions.startSetEndpointKey(form.accountId, cx);
                },
              }),
            ),
          ),
        ),
    );

  return v_flex()
    .id("am-endpoint-form")
    .w(FORM_W)
    .min_h(0)
    .h(FORM_H)
    .mb(4)
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .shadow_md()
    .overflow_hidden()
    .key_context(POPUP_KEY_CONTEXT)
    .when(Boolean(endpointFormFocus), (el) => el.track_focus(endpointFormFocus))
    .on_action(PANEL_ACTIONS.escapePopup, (_e, cx) => actions.handleEscape(cx))
    .on_key_down((e, cx) => {
      if (e.key === "escape") actions.handleEscape(cx);
    })
    .child(
      h_flex()
        .h(HEADER_H)
        .flex_none()
        .px(12)
        .items_center()
        .border_b(1)
        .border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().child(title))
        .child(
          renderGhostChip(t, {
            id: "am-endpoint-form-close",
            label: "✕",
            tooltip: tr("endpoint.form.closeTooltip"),
            onClick: (cx) => actions.closeEndpointForm(cx),
          }),
        ),
    )
    .child(body)
    .child(
      h_flex()
        .h(FOOTER_H)
        .flex_none()
        .px(12)
        .gap(6)
        .items_center()
        .border_t(1)
        .border_color(t.border)
        .child(
          div()
            .flex_1()
            .min_w(0)
            .when(Boolean(formError), (el) =>
              el.truncate().text_size(10.5).text_color(t.ansi1).tooltip(formError).child(formError),
            ),
        )
        .child(
          renderGhostChip(t, {
            id: "am-endpoint-form-cancel",
            label: tr("action.cancel"),
            onClick: (cx) => actions.closeEndpointForm(cx),
          }),
        )
        .child(
          renderPrimaryButton(t, {
            id: "am-endpoint-form-save",
            label: isEdit ? tr("action.save") : tr("action.create"),
            enabled: !form.submitting,
            pending: form.submitting,
            onClick: (cx) => actions.submitEndpointForm(cx),
            h: 26,
            px: 12,
          }),
        ),
    );
}
