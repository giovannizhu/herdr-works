// Draws what a live agent adds to the Loupe: the `working` marker on the streaming tail, the
// amber blocked card with clickable choices, and the HUD's status chip and `Blocked · Jump`
// chip. Attention colours (`theme().working`, `theme().blocked`) appear only here, and only for
// the status the agent itself reports. Pure element building; main.js owns the handlers.

import { div } from "gpui-kit";
import { createTranslator } from "./core/i18n.js";
import { TEXT_RIGHT_INSET } from "./core/overflow.js";

const EN_TR = createTranslator("en");

const CARD_INSET = 6;
const PROMPT_SIZE = 12.5;
const CHOICE_SIZE = 11.5;
const MARKER_SIZE = 10.5;

/** `#rrggbb` plus a two-digit alpha; other colour forms come back unchanged. */
function tint(color, alpha) {
  return typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color) ? `${color}${alpha}` : color;
}

/** The small `working` marker at the right end of a still-changing paragraph. */
export function streamingMarker(t, slot, tr = EN_TR) {
  return div()
    .id(`streaming-${slot.rowFrom}`)
    .absolute()
    .top(2)
    .right(TEXT_RIGHT_INSET)
    .px(5)
    .rounded(3)
    .bg(tint(t.working, "24"))
    .text_size(MARKER_SIZE)
    .text_color(t.working)
    .child(tr("agent.streamingMarker"));
}

function choiceButton(t, slot, choice, onChoice) {
  return div()
    .id(`choice-${slot.rowFrom}-${choice.key}`)
    .flex()
    .flex_row()
    .items_center()
    .gap(6)
    .px(9)
    .py(3)
    .rounded(5)
    .border_1()
    .border_color(tint(t.blocked, "80"))
    .bg(t.surface ?? t.background)
    .text_size(CHOICE_SIZE)
    .text_color(t.foreground)
    .cursor_pointer()
    .hover((s) => s.bg(tint(t.blocked, "40")))
    .on_mouse_down("left", (_event, cx) => {
      // Stopped, so picking a choice neither drags the Loupe nor takes the keyboard.
      cx.stop_propagation();
      onChoice(choice.key, cx);
    })
    .child(div().text_color(t.blocked).child(`${choice.key}.`))
    .child(div().child(choice.translated ?? choice.label));
}

/**
 * The amber card over a blocked menu's rows: the translated question, any lines the agent
 * printed between it and the menu (a command, as original monospace text), and one button per
 * choice. `onChoice(key, cx)` answers the menu.
 */
export function blockedCard(t, projection, slot, look, onChoice) {
  const parts = [];
  if (slot.prompt) {
    parts.push(div()
      .id(`blocked-prompt-${slot.rowFrom}`)
      .text_size(PROMPT_SIZE)
      .font_weight(700)
      .text_color(t.blocked)
      .child(slot.prompt.translated ?? slot.prompt.text));
  }
  for (const line of slot.detail ?? []) {
    parts.push(div()
      .id(`blocked-detail-${line.row}`)
      .font_family(look.fontFamily)
      .text_size(Math.min(12, look.fontSize))
      .text_color(t.foreground)
      .whitespace_nowrap()
      .overflow_hidden()
      .child(line.text.trim()));
  }
  parts.push(div()
    .id(`blocked-choices-${slot.rowFrom}`)
    .flex()
    .flex_row()
    .flex_wrap()
    .gap(6)
    .children(slot.choices.map((choice) => choiceButton(t, slot, choice, onChoice))));
  return div()
    .id(`blocked-${slot.rowFrom}`)
    .absolute()
    .top(slot.top)
    .left(Math.max(0, projection.textLeft - CARD_INSET))
    .right(TEXT_RIGHT_INSET)
    .min_h(slot.height)
    .rounded(7)
    .bg(t.background)
    .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
    .child(div()
      .id(`blocked-${slot.rowFrom}-body`)
      .min_h(slot.height)
      .px(12)
      .py(8)
      .flex()
      .flex_col()
      .justify_center()
      .gap(6)
      .rounded(7)
      .border_1()
      .border_color(tint(t.blocked, "8c"))
      .bg(tint(t.blocked, "24"))
      .children(parts));
}

/**
 * HUD chips for the agent: its status while `working` or `blocked`, and a `Blocked · Jump`
 * button when the blocked menu sits outside the Loupe. `onJump(cx)` brings it into view.
 */
export function agentChips(t, projection, onJump, tr = EN_TR) {
  const { status, blockedOutside } = projection.hud ?? {};
  const chips = [];
  if (status === "working") {
    chips.push(div().id("hud-working").px(5).rounded(3).bg(tint(t.working, "24")).text_color(t.working).child(tr("hud.working")));
  }
  if (status === "blocked" && blockedOutside && onJump) {
    // A move that raises the Loupe points up; scrolling the terminal down or lowering it, down.
    const rect = projection.blockedJump?.rect;
    const up = rect && projection.frame && projection.main && rect.top < projection.frame.y - projection.main.y;
    chips.push(div()
      .id("hud-jump")
      .px(6)
      .rounded(3)
      .bg(tint(t.blocked, "2e"))
      .text_color(t.blocked)
      .cursor_pointer()
      .hover((s) => s.bg(tint(t.blocked, "4d")))
      .on_mouse_down("left", (_event, cx) => {
        cx.stop_propagation();
        onJump(cx);
      })
      .child(up ? tr("hud.blockedJumpUp") : tr("hud.blockedJumpDown")));
  } else if (status === "blocked") {
    chips.push(div().id("hud-blocked").px(5).rounded(3).bg(tint(t.blocked, "24")).text_color(t.blocked).child(tr("hud.blocked")));
  }
  return chips;
}
