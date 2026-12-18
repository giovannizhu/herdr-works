// Voice settings' model manager: every catalog model in a row with its own state (not installed,
// installed, found on this Mac, in use) and its actions (Install, Use, Remove), and the confirm
// before the model in use is removed. The states come from core/settings.js; every text is a
// catalog key (voice ADR 0003, voice ADR 0005).
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { button, card, label, note, radioDot } from "./settings-parts.js";

// One line each on what a model trades; ids are MODEL_CHOICES ids (core/models.js).
const MODEL_NOTES = {
  "large-v3-turbo-q5_0": "settings.model.note.turboQ5",
  "large-v3-turbo-q8_0": "settings.model.note.turboQ8",
  "small-q5_1": "settings.model.note.smallQ5",
};

function tag(t, id, text, strong) {
  return div()
    .id(id)
    .flex_none()
    .whitespace_nowrap()
    .text_size(11)
    .text_color(strong ? t.accent : t.dim)
    .child(text);
}

// The actions a row offers, by its state. While a Setup Run or a removal is going on, none act.
function actions(t, tr, m, { locked, onInstall, onUse, onRemove }) {
  const id = (name) => `voice-settings-model-${name}-${m.id}`;
  const opts = { disabled: locked };
  const out = [];
  if (m.state === "missing") out.push(button(t, id("install"), tr("settings.model.install"), (cx) => onInstall(m.id, cx), opts));
  if (m.canUse) out.push(button(t, id("use"), tr("settings.model.use"), (cx) => onUse(m.id, cx), opts));
  // A found file is removed only from use: Remove forgets it, and a found file not in use has nothing to forget.
  if (m.state === "installed" || (m.state === "found" && m.inUse && !m.canUse)) {
    out.push(button(t, id("remove"), tr("settings.model.remove"), (cx) => onRemove(m.id, cx), opts));
  }
  return out;
}

// Asked before the model in use goes: Voice then has no model until another is used or installed.
function confirmRow(t, tr, m, { onConfirm, onCancel }) {
  return v_flex()
    .id("voice-settings-model-confirm")
    .gap(8)
    .px(8)
    .pb(6)
    .child(note(t, tr(m.state === "found" ? "settings.model.confirmForget" : "settings.model.confirmRemove"), t.ansi1))
    .child(
      h_flex()
        .gap(8)
        .child(button(t, "voice-settings-model-confirm-remove", tr("settings.model.remove"), onConfirm, { danger: true }))
        .child(button(t, "voice-settings-model-confirm-cancel", tr("settings.model.cancel"), onCancel)),
    );
}

/** The speech models: each row with its size, what it trades, its state and its actions. */
export function modelCard(t, tr, snap, handlers) {
  const busy = snap.setup?.status === "running";
  const locked = !handlers.loaded || busy || snap.engine.removing || Boolean(snap.confirmRemove);
  const rows = snap.models.map((m) => {
    const row = h_flex()
      .id(`voice-settings-model-${m.id}`)
      .px(8)
      .py(6)
      .gap(10)
      .items_center()
      .rounded(6)
      .when(m.inUse, (el) => el.bg(t.raised))
      .child(radioDot(t, m.inUse, false))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(label(t, `${m.name} · ${m.size}`))
          .child(note(t, tr(MODEL_NOTES[m.id])))
          .when(Boolean(m.path), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(tr("settings.model.foundAt", { path: m.path })))),
      )
      .when(m.inUse, (el) => el.child(tag(t, `voice-settings-model-in-use-${m.id}`, tr("settings.model.inUse"), true)))
      .when(m.state === "found" && m.canUse, (el) => el.child(tag(t, `voice-settings-model-found-${m.id}`, tr("settings.model.found"), false)))
      .children(actions(t, tr, m, { ...handlers, locked }));
    if (snap.confirmRemove !== m.id) return row;
    return v_flex().rounded(6).bg(t.raised).child(row).child(confirmRow(t, tr, m, handlers));
  });
  const footer = busy ? "settings.model.busy" : snap.engine.removing ? "settings.model.removing" : "settings.model.switchNote";
  return card(t, "voice-settings-model").children(rows).child(note(t, tr(footer)));
}
