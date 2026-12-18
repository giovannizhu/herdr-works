// The small GPUI pieces Voice settings is built from: cards, notes, buttons, the keycap, the toggle,
// the radio dot and the progress bar. Destructive actions and errors use the theme's red (ansi1),
// never the agent-attention tokens.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";

export const stop = (_e, cx) => cx.stop_propagation();

export function card(t, id) {
  return v_flex().id(id).px(12).py(10).gap(8).rounded(8).bg(t.chrome).border_1().border_color(t.border);
}

export function sectionTitle(t, text) {
  return div().text_size(11.5).font_semibold().text_color(t.dim).child(text);
}

export function note(t, text, color = t.dim) {
  return div().text_size(11.5).line_height("16px").text_color(color).whitespace_normal().child(text);
}

export function label(t, text) {
  return div().text_size(12.5).font_medium().text_color(t.foreground).truncate().child(text);
}

export function button(t, id, text, onClick, { danger = false, disabled = false, primary = false } = {}) {
  const fill = primary && !disabled;
  return div()
    .id(id)
    .flex_none()
    .h(26)
    .px(10)
    .flex()
    .items_center()
    .rounded(6)
    .text_size(12)
    .border_1()
    .border_color(fill ? t.accent : danger && !disabled ? t.ansi1 : t.border)
    .bg(fill ? t.accent : t.raised)
    .text_color(disabled ? t.dim : fill ? t.accent_foreground ?? t.foreground : danger ? t.ansi1 : t.foreground)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => (fill ? s : s.bg(t.hover))))
    .on_mouse_down("left", stop)
    .when(!disabled, (el) => el.on_click((_e, cx) => onClick(cx)))
    .child(text);
}

export function keycap(t, text, { live = false, id = "voice-settings-chord" } = {}) {
  return div()
    .id(id)
    .flex_none()
    .h(26)
    .min_w(64)
    .px(10)
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .border_1()
    .border_color(live ? t.accent : t.border)
    .bg(t.surface)
    .text_size(12.5)
    .font_medium()
    .text_color(live ? t.accent : t.foreground)
    .child(text);
}

export function togglePill(t, on) {
  return h_flex()
    .w(36)
    .h(20)
    .px(2)
    .flex_none()
    .items_center()
    .rounded_full()
    .bg(on ? t.accent : t.raised)
    .border_1()
    .border_color(on ? t.accent : t.border)
    .when(on, (el) => el.justify_end())
    .child(div().size(14).rounded_full().bg(on ? t.accent_foreground ?? t.foreground : t.muted));
}

export function radioDot(t, on, disabled) {
  return h_flex()
    .size(16)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded_full()
    .border_1()
    .border_color(on ? t.accent : t.border)
    .bg(t.surface)
    .when(on, (el) => el.child(div().size(8).rounded_full().bg(disabled ? t.dim : t.accent)));
}

// A status line: a small dot (accent when done, hollow when missing) and its text.
export function statusLine(t, id, text, done) {
  return h_flex()
    .id(id)
    .gap(8)
    .items_center()
    .child(
      div()
        .size(7)
        .flex_none()
        .rounded_full()
        .border_1()
        .border_color(done ? t.accent : t.dim)
        .when(done, (el) => el.bg(t.accent)),
    )
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(done ? t.foreground : t.muted).child(text));
}

export function progressBar(t, fraction) {
  return div()
    .id("voice-settings-setup-bar")
    .w_full()
    .h(4)
    .rounded_full()
    .bg(t.border)
    .child(div().h_full().rounded_full().bg(t.accent).w(`${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`).transition("width", 200));
}

// A row of choices, one selected (the Capsule size). Fixed-width segments, so nothing shifts on pick.
export function segmented(t, id, options, value, onPick) {
  return h_flex()
    .id(id)
    .p(2)
    .gap(2)
    .flex_none()
    .rounded(7)
    .bg(t.surface)
    .border_1()
    .border_color(t.border)
    .children(
      options.map((option) => {
        const on = option.value === value;
        return div()
          .id(`${id}-${option.value}`)
          .w(72)
          .h(22)
          .flex()
          .items_center()
          .justify_center()
          .rounded(5)
          .text_size(12)
          .bg(on ? t.raised : t.surface)
          .text_color(on ? t.foreground : t.muted)
          .when(on, (el) => el.font_medium())
          .when(!on, (el) => el.cursor_pointer().hover((s) => s.text_color(t.foreground)))
          .on_mouse_down("left", stop)
          .when(!on, (el) => el.on_click((_e, cx) => onPick(option.value, cx)))
          .child(option.label);
      }),
    );
}
