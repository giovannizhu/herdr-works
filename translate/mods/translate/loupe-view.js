// Draws one Loupe projection: accent edges, soft edge fades, the two resize pills, the HUD (label,
// approximate marker, Alt-screen badge, Refresh, X-Ray toggle, Settings, Close), and each
// translated slot in place on the terminal background. The body itself is clear, so every slot
// it does not paint (Passthrough, untranslated, streaming) shows the live terminal beneath.
// Pure element building; the caller wires the gesture handlers it passes in.

import { div } from "gpui-kit";
import { createTranslator } from "./core/i18n.js";
import { HUD_HEIGHT, HUD_TOP, TEXT_RIGHT_INSET } from "./core/overflow.js";
import { agentChips, blockedCard, streamingMarker } from "./agent-view.js";
import { costChips } from "./cost-view.js";
import { decorateSlot } from "./translation-view.js";

const EN_TR = createTranslator("en");

const EDGE = 2;
const FADE_STEPS = ["e6", "a6", "66", "26"];
const FADE_STEP_PX = 3;
const PILL_WIDTH = 52;
const PILL_WIDTH_HOVER = 84;
const PILL_HEIGHT = 4;
const PILL_HIT_HEIGHT = 12;
const HUD_TEXT = 11;
// The Close button is a square inside the HUD's height, with the HUD's left inset on its right.
const CLOSE_SIZE = HUD_HEIGHT - 4;
// The approved prototype's HUD tab is 27px tall; HUD_HEIGHT (24px) keeps it within 15% while
// covering less of the first row. Its place lives in core/overflow.js, which keeps the Copy
// strip clear of it.
// Painted slots (and a quiet Loupe) cover the terminal fully, so no source text shows through a
// translation; X-Ray Peek drops the background to 35% over 120 ms.
const BODY_OPACITY = 1;
const XRAY_OPACITY = 0.35;
const XRAY_EASE = { duration: 120, easing: "ease-out" };

/** `#rrggbb` plus a two-digit alpha; other colour forms come back unchanged. */
export function withAlpha(color, alpha) {
  return typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color) ? `${color}${alpha}` : color;
}

function fade(t, edge, xray) {
  const strips = FADE_STEPS.map((alpha, i) =>
    div().id(`fade-${edge}-${i}`).w_full().h(FADE_STEP_PX).bg(withAlpha(t.background, alpha)),
  );
  const column = div()
    .id(`fade-${edge}`)
    .absolute()
    .left(0)
    .w_full()
    .flex()
    .flex_col()
    .opacity(xray ? 0 : 1)
    .transition("opacity", XRAY_EASE);
  return edge === "top"
    ? column.top(EDGE).children(strips)
    : column.bottom(EDGE).children(strips.reverse());
}

function pill(t, edge, hovered, onPress, onHover) {
  const hit = div()
    .id(`pill-${edge}`)
    .absolute()
    .left(0)
    .w_full()
    .h(PILL_HIT_HEIGHT)
    .flex()
    .justify_center()
    .cursor_row_resize()
    .on_hover((on, cx) => onHover(edge, on, cx))
    .on_mouse_down("left", (event, cx) => onPress(edge, event, cx))
    .child(
      div()
        .id(`pill-${edge}-bar`)
        .mt(edge === "top" ? 0 : PILL_HIT_HEIGHT - PILL_HEIGHT)
        .w(hovered ? PILL_WIDTH_HOVER : PILL_WIDTH)
        .transition("width", { duration: 120, easing: "ease-out" })
        .h(PILL_HEIGHT)
        .rounded(PILL_HEIGHT / 2)
        .bg(t.accent),
    );
  // The hit strip straddles the edge so the pill is easy to catch.
  return edge === "top" ? hit.top(0) : hit.bottom(0);
}

// The background fill is its own layer so X-Ray can fade it without fading the text. `shown`
// false leaves it clear (a slot the Loupe does not paint), fading in when the slot is painted.
function backdrop(t, id, xray, shown = true) {
  return div()
    .id(id)
    .absolute()
    .top(0)
    .left(0)
    .size_full()
    .bg(t.background)
    .opacity(shown ? (xray ? XRAY_OPACITY : BODY_OPACITY) : 0)
    .transition("opacity", XRAY_EASE);
}

// Only painted slots (a translation or a folded paragraph; core/loupe-engine.js paintsSlot) cover
// their rows; every other slot, Passthrough included, is a clear window onto the live terminal,
// so nothing from an older read is ever drawn over rows the terminal has redrawn since. Unpainted
// prose slots keep an empty box so a translation that arrives fades in over the same rows.
// A slot's box covers both its own rows and where its fit (core/overflow.js) put it, so a pushed
// slot still hides its original rows. Slots are painted last to first: a slot spilling past its
// rows then paints over the top of the next slot's box, never under it.
function slotLayers(t, projection, look, xray, actions, tr) {
  return projection.slots.filter((slot) => slot.kind !== "passthrough" && slot.kind !== "blocked").map((slot) => {
    const fit = slot.fit ?? { top: slot.top, height: slot.height };
    const boxTop = Math.min(slot.top, fit.top);
    const boxHeight = Math.max(slot.top + slot.height, fit.top + fit.height) - boxTop;
    const content = div()
      .id(`slot-${slot.rowFrom}-fit`)
      .absolute()
      .left(0)
      .right(0)
      .top(fit.top - boxTop)
      .h(fit.height)
      .child(decorateSlot(t, projection, slot, look, slot.state === "translated" ? actions : null, tr))
      .children(slot.kind === "streaming" ? [streamingMarker(t, slot, tr)] : []);
    let box = div()
      .id(`slot-${slot.rowFrom}`)
      .absolute()
      .left(0)
      .right(0)
      .top(boxTop)
      .h(boxHeight)
      .overflow_hidden()
      .child(backdrop(t, `slot-${slot.rowFrom}-body`, xray, Boolean(slot.painted)))
      .child(content);
    if (actions && slot.state === "translated") box = box.on_hover((on, cx) => actions.onHover(slot.key, on, cx));
    return box;
  }).reverse();
}

function quietLine(t, projection, tr) {
  return div()
    .id("quiet")
    .absolute()
    .left(0)
    .right(0)
    .top(0)
    .bottom(0)
    .flex()
    .items_center()
    .justify_center()
    .text_size(13)
    .text_color(t.muted)
    .child(tr.msg(projection.quiet.message ?? projection.quiet.text));
}

function hudChip(t, id, text) {
  return div()
    .id(id)
    .px(5)
    .rounded(3)
    .border_1()
    .border_color(t.border)
    .text_color(t.muted)
    .child(text);
}

function refreshButton(t, onRefresh, tr) {
  return div()
    .id("hud-refresh")
    .px(6)
    .rounded(3)
    .text_color(t.accent)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_event, cx) => onRefresh(cx))
    .child(tr("hud.refresh"));
}

function xrayToggle(t, xray, onXray, tr) {
  return div()
    .id("hud-xray")
    .px(5)
    .rounded(3)
    .border_1()
    .border_color(xray ? t.accent : t.border)
    .when(xray, (el) => el.bg(withAlpha(t.accent, "26")))
    .text_color(xray ? t.accent : t.muted)
    .cursor_pointer()
    // Stopped, so the toggle neither drags the Loupe nor gives it the keyboard.
    .on_mouse_down("left", (event, cx) => onXray(event, cx))
    .child(tr("hud.xray"));
}

function settingsButton(t, onSettings, tr) {
  return div()
    .id("hud-settings")
    .px(5)
    .rounded(3)
    .text_color(t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_event, cx) => {
      cx.stop_propagation();
      onSettings(cx);
    })
    .child(tr("common.settings"));
}

function replyToggle(t, open, onReply, tr) {
  return div()
    .id("hud-reply")
    .px(5)
    .rounded(3)
    .border_1()
    .border_color(open ? t.accent : t.border)
    .when(open, (el) => el.bg(withAlpha(t.accent, "26")))
    .text_color(open ? t.accent : t.muted)
    .cursor_pointer()
    // Stopped, so the toggle never drags the Loupe.
    .on_mouse_down("left", (event, cx) => onReply(event, cx))
    .child(tr("hud.reply"));
}

function closeButton(t, onClose) {
  return div()
    .id("hud-close")
    .size(CLOSE_SIZE)
    .mr(2)
    .flex()
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(3)
    .text_color(t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    // Stopped, so the press neither drags the Loupe nor gives it the keyboard first.
    .on_mouse_down("left", (_event, cx) => {
      cx.stop_propagation();
      onClose(cx);
    })
    .child("✕");
}

function hud(t, projection, { onRefresh, onXray, onReply, replyOpen, onJump, onSettings, onClose }, xray, tr) {
  if (projection.hud?.visible === false) return null;
  const parts = [];
  if (!projection.quiet) {
    const { label, labelMessage, approximate, altScreen } = projection.hud;
    const resolvedLabel = tr.msg(labelMessage ?? label);
    // ≈ marks geometry that is only estimated, so alignment may be off by a few pixels.
    const text = approximate && resolvedLabel ? `≈ ${resolvedLabel}` : resolvedLabel;
    if (text) parts.push(div().id("hud-label").child(text));
    if (altScreen) {
      parts.push(hudChip(t, "hud-alt", tr("hud.altScreen")));
      if (onRefresh) parts.push(refreshButton(t, onRefresh, tr));
    }
    parts.push(...agentChips(t, projection, onJump, tr));
    parts.push(...costChips(t, projection, tr));
  }
  const draw = {
    xray: onXray ? () => xrayToggle(t, xray, onXray, tr) : null,
    reply: onReply ? () => replyToggle(t, Boolean(replyOpen), onReply, tr) : null,
    settings: onSettings ? () => settingsButton(t, onSettings, tr) : null,
    close: onClose ? () => closeButton(t, onClose) : null,
  };
  for (const name of projection.hud?.controls ?? []) {
    if (draw[name]) parts.push(draw[name]());
  }
  if (!parts.length) return null;
  return div()
    .id("hud")
    .absolute()
    .top(HUD_TOP)
    .right(TEXT_RIGHT_INSET)
    .h(HUD_HEIGHT)
    .flex()
    .items_center()
    .gap(6)
    .pl(6)
    .rounded(4)
    .bg(t.background)
    .text_size(HUD_TEXT)
    .text_color(t.muted)
    .whitespace_nowrap()
    .children(parts);
}

/**
 * The Loupe body for `projection`, `height` logical px tall.
 * `handlers`: `{ onBodyPress(event, cx), onPillPress(edge, event, cx), onPillHover(edge, on, cx) }`,
 * plus optional `onWheel(event, cx)`, `onRefresh(cx)` (the Alt-screen Refresh button),
 * `onXray(event, cx)` (without it the HUD has no X-Ray toggle), `onReply(event, cx)` with
 * `replyOpen` (the Composer's Reply toggle), `onChoice(key, cx)` (answers a blocked menu;
 * without it no blocked card is drawn), `onJump(cx)` (the Blocked · Jump chip), and
 * `slotActions` (`{ hovered, copied, onHover(key, on, cx), onCopy(slot, cx), onExpand(slot, cx) }`,
 * the translated slots' Copy strip and Expand control), `onSettings(cx)` (the HUD's Settings
 * button), and `onClose(cx)` (the HUD's Close button, shown even while the Loupe is quiet).
 * `hoveredPill`: "top" | "bottom" | null. `xray`: whether X-Ray Peek is on. `layers`: extra
 * elements drawn over the content (the Setup card, the error strip).
 */
export function renderLoupe(t, projection, look, handlers, hoveredPill = null, xray = false, layers = [], tr = EN_TR) {
  const top = hud(t, projection, handlers, xray, tr);
  const content = projection.quiet ? [quietLine(t, projection, tr)] : slotLayers(t, projection, look, xray, handlers.slotActions ?? null, tr);
  if (!projection.quiet && handlers.onChoice) {
    for (const slot of projection.slots) {
      if (slot.kind === "blocked") content.push(blockedCard(t, projection, slot, look, handlers.onChoice));
    }
  }
  let body = div()
    .id("loupe")
    .relative()
    .size_full()
    .overflow_hidden()
    .on_mouse_down("left", (event, cx) => handlers.onBodyPress(event, cx));
  if (handlers.onWheel) body = body.on_scroll_wheel((event, cx) => handlers.onWheel(event, cx));
  // A quiet Loupe has no slots, so the body paints its own background behind the quiet line.
  if (projection.quiet) body = body.child(backdrop(t, "loupe-body", xray));
  return body
    .children(content)
    .child(fade(t, "top", xray))
    .child(fade(t, "bottom", xray))
    // Accent edges are drawn strips, not borders, so slot tops stay relative to the outer edge.
    .child(div().id("edge-top").absolute().top(0).left(0).w_full().h(EDGE).bg(t.accent))
    .child(div().id("edge-bottom").absolute().bottom(0).left(0).w_full().h(EDGE).bg(t.accent))
    .children(top ? [top] : [])
    .children(layers)
    .child(pill(t, "top", hoveredPill === "top", handlers.onPillPress, handlers.onPillHover))
    .child(pill(t, "bottom", hoveredPill === "bottom", handlers.onPillPress, handlers.onPillHover));
}
