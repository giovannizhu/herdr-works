// Pure GPUI view renderer for the Peek Window's quick-reply body (ADR 0010): your last prompt
// and what the agent said or is doing, read from its own transcript, above a single-line
// reply composer. Everything above the composer scrolls as one column; nothing is cut short.
// The column keeps the newest output in view while the user is at its end.
// The one exception: a blocked menu's choices sit in a fixed block between that column and the
// composer, so every choice stays in view however long the held tool call is.
// - blocked: the held tool call (scrolls), then the menu's numbered choices as plain rows (fixed)
// - working: the tool it runs now and its narration so far, both live
// - done / idle: its last reply as Markdown
// - no transcript: the terminal's cleaned-up screen, in the terminal font
// - ended: a quiet note; the composer is disabled
// No chat bubbles, no terminal well, no pills holding text, and no hint line under the input.

import { div } from "gpui-kit";
import { h_flex, v_flex, Input, TextView } from "gpui-base";
import { isLightTheme } from "./core/accent.js";
import { hexAlpha } from "./core/color.js";
import { RADIUS, SPACE, TYPE, disabledInk } from "./core/scale.js";
import {
  PEEK_ACTIONS,
  PEEK_KEY_CONTEXT,
  PEEK_WINDOW_MAX_MENU_CHOICES,
  resolveBlockedPromptMessage,
} from "./core/peek-window.js";

const COMPOSER_HEIGHT = 34;
const ROW_RADIUS = RADIUS.md;
// A choice row's height when its label fits one line (the window sizes for this many).
const CHOICE_ROW_MIN_HEIGHT = 26;

const stop = (_e, cx) => cx.stop_propagation();

function renderKeyGlyph(t, text, monoFont) {
  return div()
    .flex_none()
    .min_w(18)
    .text_size(TYPE.sm)
    .font_family(monoFont)
    .text_color(t.muted)
    .child(text);
}

function renderChoiceRow(t, id, glyph, label, { monoFont, disabled, tooltip, onPick }) {
  const row = h_flex()
    .id(id)
    .w_full()
    .min_h(CHOICE_ROW_MIN_HEIGHT)
    .px(SPACE.s4)
    .py(SPACE.s2)
    .gap(SPACE.s4)
    .items_start()
    .rounded(ROW_RADIUS)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      if (!disabled) onPick?.(cx);
    })
    .child(renderKeyGlyph(t, glyph, monoFont))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .text_size(TYPE.md)
        .line_height("18px")
        .text_color(disabled ? disabledInk(t) : t.foreground)
        .child(label),
    );
  return tooltip ? row.tooltip(tooltip) : row;
}

function renderBlockedMessage(t, message) {
  const lines = String(message).split("\n").filter((l) => l.length > 0);
  if (lines.length <= 1) {
    return div()
      .w_full()
      .px(SPACE.s4)
      .whitespace_normal()
      .text_size(TYPE.md)
      .line_height("18px")
      .text_color(t.foreground)
      .child(lines[0] ?? message);
  }
  return v_flex()
    .w_full()
    .px(SPACE.s4)
    .gap(SPACE.s1)
    .children(
      lines.map((line) =>
        div()
          .w_full()
          .whitespace_normal()
          .text_size(TYPE.md)
          .line_height("18px")
          .text_color(t.foreground)
          .child(line),
      ),
    );
}

function hasMenu(feed) {
  return Array.isArray(feed?.menu) && feed.menu.length > 0;
}

function blockedChoices(feed, ui) {
  return hasMenu(feed)
    ? feed.menu.map((c) => ({ glyph: c.key, label: c.label, command: { kind: "choice", key: c.key } }))
    : [
        { glyph: "↵", label: ui.labels.approve, command: { kind: "key", key: "enter" } },
        { glyph: "esc", label: ui.labels.reject, command: { kind: "key", key: "esc" } },
      ];
}

// What the agent asks about: the held tool call and its prompt. Scrolls with the column.
function renderBlocked(vm, feed, t, ui) {
  const message = resolveBlockedPromptMessage(vm, feed);
  const keyHint = hasMenu(feed) ? `1–${feed.menu.length} · esc` : "↵ · esc";
  // The header already says it needs you: name what it asks about (the held tool call), and fall
  // back to the prompt's own kind only when the transcript has no tool call to show.
  const titleLeft = feed.activity
    ? renderActivityLine(t, feed.activity, ui, t.blocked, { padded: false })
    : div().text_size(TYPE.sm).font_semibold().text_color(t.blocked).child(vm.blockedKindLabel);
  const titleRow = h_flex()
    .w_full()
    .min_w(0)
    .px(SPACE.s4)
    .gap(SPACE.s4)
    .items_center()
    .child(div().flex_1().min_w(0).child(titleLeft))
    .when(!ui.hasText, (el) =>
      el.child(
        div()
          .flex_none()
          .text_size(TYPE.xs)
          .font_family(ui.monoFont)
          .text_color(t.dim)
          .child(keyHint),
      ),
    );

  return v_flex()
    .w_full()
    .gap(SPACE.s4)
    .child(titleRow)
    .when(Boolean(message), (el) => el.child(renderBlockedMessage(t, message)));
}

// The menu's numbered choices (or Approve / Reject): a fixed block above the composer that never
// shrinks, so the window (sized for up to PEEK_WINDOW_MAX_MENU_CHOICES) shows every choice
// without scrolling. Only past that cap does the block take a fixed height and scroll on its own:
// a scroll container in this column must have a definite height, because one sized by content
// takes the space the prompt's scroll column above needs (seen live).
function renderBlockedChoices(feed, t, ui, handlers) {
  const key = ui.key;
  const choices = blockedChoices(feed, ui);
  const cap = PEEK_WINDOW_MAX_MENU_CHOICES;
  return v_flex()
    .id(`peek-choices-${key}`)
    .w_full()
    .flex_none()
    .when(choices.length > cap, (el) =>
      el.h(cap * CHOICE_ROW_MIN_HEIGHT + (cap - 1) * SPACE.s1).overflow_y_scrollbar(),
    )
    .gap(SPACE.s1)
    .children(
      choices.map((c, i) =>
        renderChoiceRow(t, `peek-choice-${key}-${i}`, c.glyph, c.label, {
          monoFont: ui.monoFont,
          disabled: ui.sending,
          onPick: (cx) => handlers.onCommand?.(c.command, cx),
        }),
      ),
    );
}

function renderActivityLine(t, activity, ui, dot = t.working, { padded = true } = {}) {
  return h_flex()
    .w_full()
    .min_w(0)
    .when(padded, (el) => el.px(SPACE.s4))
    .gap(SPACE.s4)
    .items_center()
    .child(div().flex_none().size(6).rounded_full().bg(dot))
    .child(
      div()
        .flex_none()
        .text_size(TYPE.md)
        .font_medium()
        .text_color(t.foreground)
        .child(activity?.tool || ui.labels.working),
    )
    .when(Boolean(activity?.detail), (el) =>
      el.child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(TYPE.md)
          .font_family(ui.monoFont)
          .text_color(t.muted)
          .child(activity.detail),
      ),
    );
}

function renderMarkdown(t, id, markdown, { muted = false } = {}) {
  return div()
    .w_full()
    .px(SPACE.s4)
    .text_size(TYPE.md)
    .line_height("19px")
    .text_color(muted ? t.muted : t.foreground)
    .child(TextView.markdown(id, markdown).selectable(true).raw_html(false));
}

// Your last prompt: context for the reply under it, quieter than the reply itself.
function renderPrompt(t, prompt, ui) {
  return h_flex()
    .w_full()
    .min_w(0)
    .px(SPACE.s4)
    .gap(SPACE.s4)
    .items_start()
    .child(
      div()
        .flex_none()
        .text_size(TYPE.md)
        .line_height("18px")
        .font_family(ui.monoFont)
        .text_color(t.dim)
        .child("›"),
    )
    .child(
      div()
        .flex_1()
        .min_w(0)
        .text_size(TYPE.md)
        .line_height("18px")
        .text_color(t.muted)
        .child(prompt),
    );
}

// The screen as the terminal draws it: one row per line, never rewrapped.
function renderScreen(t, screen, ui) {
  return v_flex()
    .w_full()
    .min_w(0)
    .px(SPACE.s4)
    .text_size(TYPE.sm)
    .font_family(ui.monoFont)
    .text_color(t.foreground)
    .children(
      screen
        .split("\n")
        .map((line) => div().w_full().h(16).min_w(0).truncate().child(line || " ")),
    );
}

function renderQuiet(t, text) {
  return div().w_full().px(SPACE.s4).py(SPACE.s1).text_size(TYPE.md).text_color(t.muted).child(text);
}

function renderContent(vm, feed, t, ui, handlers) {
  const key = ui.key;
  if (vm.status === "ended") return renderQuiet(t, ui.labels.ended);
  if (vm.status === "blocked") return renderBlocked(vm, feed, t, ui);

  const col = v_flex().w_full().gap(SPACE.s4);
  if (feed.prompt) col.child(renderPrompt(t, feed.prompt, ui));

  if (vm.status === "working" && feed.source === "transcript") {
    col.child(renderActivityLine(t, feed.activity, ui));
    if (feed.interim) col.child(renderMarkdown(t, `peek-interim-${key}`, feed.interim, { muted: true }));
    return col;
  }

  // done / idle / unknown: the agent's last answer; without a transcript, its screen.
  const reply = feed.reply || feed.interim;
  if (reply) return col.child(renderMarkdown(t, `peek-reply-${key}`, reply));
  if (feed.screen) return col.child(renderScreen(t, feed.screen, ui));
  if (ui.loading) return col.child(renderQuiet(t, ui.labels.loading));
  return col.child(renderQuiet(t, vm.oscMsg || ui.labels.empty));
}

function renderErrorBanner(t, ui, handlers) {
  const key = ui.key;
  const light = isLightTheme(t);
  return h_flex()
    .id(`peek-error-${key}`)
    .w_full()
    .flex_none()
    .min_h(26)
    .px(SPACE.s4)
    .py(SPACE.s2)
    .gap(SPACE.s4)
    .items_center()
    .rounded(RADIUS.md)
    .border_1()
    .border_color(hexAlpha(t.blocked, light ? "40" : "4d"))
    .bg(hexAlpha(t.blocked, light ? "14" : "1f"))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(TYPE.sm)
        .line_height("16px")
        .text_color(t.blocked)
        .child(ui.labels.errorBanner),
    )
    .child(
      h_flex()
        .id(`peek-error-focus-${key}`)
        .flex_none()
        .h(20)
        .px(SPACE.s3)
        .items_center()
        .justify_center()
        .rounded(RADIUS.sm)
        .bg(hexAlpha(t.blocked, light ? "1f" : "2e"))
        .text_size(TYPE.sm)
        .font_semibold()
        .text_color(t.blocked)
        .cursor_pointer()
        .hover((s) => s.bg(t.blocked).text_color(t.background))
        .on_mouse_down("left", stop)
        .on_mouse_down("right", stop)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          handlers.onFocus?.(cx);
        })
        .child(ui.labels.focusAction),
    );
}

function renderComposer(vm, t, ui, handlers) {
  const key = ui.key;
  const disabled = vm.status === "ended";
  const canSend = ui.hasText && !ui.sending && !disabled;
  const borderColor = ui.error ? t.blocked : ui.inputFocused ? t.accent : t.input;

  return h_flex()
    .id(`peek-composer-${key}`)
    .w_full()
    .h(COMPOSER_HEIGHT)
    .flex_none()
    .pl(SPACE.s4)
    .pr(SPACE.s2)
    .gap(SPACE.s3)
    .items_center()
    .rounded(RADIUS.lg)
    .border_1()
    .border_color(borderColor)
    .bg(t.background)
    .cursor_text()
    .on_mouse_down("left", (_e, cx) => {
      cx.stop_propagation();
      handlers.onFocusInput?.(cx);
    })
    .child(
      div()
        .relative()
        .flex_1()
        .min_w(0)
        .h_full()
        .child(Input.new(ui.input).size_full().text_size(TYPE.md).text_color(t.foreground))
        .when(!ui.hasText, (el) =>
          el.child(
            h_flex()
              .absolute()
              .top_0()
              .left_0()
              .size_full()
              .items_center()
              .text_size(TYPE.md)
              .text_color(t.dim)
              .child(div().truncate().child(ui.placeholder)),
          ),
        ),
    )
    .child(
      h_flex()
        .id(`peek-send-${key}`)
        .flex_none()
        .size(26)
        .items_center()
        .justify_center()
        .rounded(RADIUS.md)
        .text_size(TYPE.md)
        .text_color(canSend ? t.accent : disabledInk(t))
        .when(canSend, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
        .tooltip(ui.labels.sendTooltip)
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (canSend) handlers.onSubmit?.(cx);
        })
        .child(ui.sending ? "…" : "↵"),
    );
}

/**
 * `vm`: resolvePeekBodyViewModel output. `feed`: transcript feed state. `ui`: `{ key, input,
 * hasText, inputFocused, sending, error, loading, placeholder, labels, monoFont, focusHandle,
 * scrollHandle }`. `handlers`: `{ onCommand, onSubmit, onFocusInput, onFocus, onClose, onKey,
 * onScrollWheel, onPointer }`.
 */
export function renderPeekBody(vm, feed, t, ui, handlers = {}) {
  const key = ui.key;
  return v_flex()
    .id(`peek-body-${key}`)
    .track_focus(ui.focusHandle)
    .key_context(PEEK_KEY_CONTEXT)
    .on_action(PEEK_ACTIONS.close, (_e, cx) => {
      cx.stop_propagation?.();
      handlers.onClose?.(cx);
    })
    .on_key_down((e, cx) => handlers.onKey?.(e, cx))
    // Where the window is now (after a drag): the resize keeps it there.
    .on_mouse_move((e, _cx) => handlers.onPointer?.(e))
    .size_full()
    .min_h(0)
    .gap(SPACE.s4)
    .bg(t.popover)
    .text_color(t.foreground)
    .child(
      v_flex()
        .id(`peek-body-scroll-${key}`)
        .flex_1()
        .min_h(0)
        .pt(SPACE.s1)
        .pb(SPACE.s1)
        .overflow_y_scrollbar()
        .when(Boolean(ui.scrollHandle), (el) => el.track_scroll(ui.scrollHandle))
        .on_scroll_wheel((e, cx) => handlers.onScrollWheel?.(e, cx))
        .child(div().w_full().flex_none().child(renderContent(vm, feed, t, ui, handlers)))
        // Child 1, the end of the column: following the newest output scrolls this into view.
        .child(div().id(`peek-body-end-${key}`).w_full().h(0).flex_none()),
    )
    .when(vm.status === "blocked", (el) => el.child(renderBlockedChoices(feed, t, ui, handlers)))
    .when(Boolean(ui.error), (el) => el.child(renderErrorBanner(t, ui, handlers)))
    .child(renderComposer(vm, t, ui, handlers));
}
