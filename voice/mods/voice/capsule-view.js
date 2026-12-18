// The Capsule: a frameless pill drawn from theme() tokens. Idle shows the mic and a hint; listening
// shows a stop button, the level meter, the Preview (or a status line before any words), the Target
// and ✕; finishing shows that the recording is being recognized. A ✓ replaces the meter (or, when
// idle, the hint) for a moment after each Commit. Presses the Capsule does not stop drag it: the grip
// has no handler, so a drag never reaches the mic. The mic reports its press and release; the
// controller tells a hold from a tap.
//
// Every look of one Capsule size keeps one width on purpose (Narrow 280, Standard 360, Wide 480; Mini
// is the mic button alone): a kind:"window" overlay grows to the right from its top-left corner, so
// the Capsule moves itself to keep its right edge when the size changes (main.js), never mid-Dictation.
// Long text is cut at the end with an ellipsis, except the Preview: it keeps its end, the words just
// spoken, and drops the start. The − on the resting pill hides the Capsule until the show-or-hide
// shortcut (or Voice settings) brings it back; the dictation shortcut still works meanwhile.
//
// Pending Segments show as an amber strip under the pill (theme `ansi3`: the attention tokens
// working/blocked/done stay reserved for agents), with a Discard button. While idle with focus off an
// agent, the pill is dimmed: a press then only explains why in a toast.
//
// The pill sits inside a transparent CAPSULE_GUTTER that holds its small shadow: a frameless window
// clips what is drawn past its bounds, and a larger shadow would show a hard edge on light themes.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { CAPSULE_GUTTER, PILL_HEIGHT, STRIP_GAP, STRIP_HEIGHT } from "./core/capsule.js";
import { setupRow } from "./setup-view.js";
import { tint } from "./core/tint.js";

const HEIGHT = PILL_HEIGHT;
const MIC = 32;
// The Target's label gets less room on a Narrow pill, so the Preview keeps some.
const targetMax = (width) => (width < 320 ? 64 : 96);
const DIMMED = 0.5;

function stop(cx) {
  cx.stop_propagation();
}

function grip(t) {
  const dot = () => div().w(2).h(2).rounded_full().bg(t.muted);
  const column = () => v_flex().gap(3).child(dot()).child(dot()).child(dot());
  return h_flex().id("grip").gap(3).px(4).h_full().items_center().cursor_grab().opacity(0.7)
    .child(column()).child(column());
}

// `icon` overrides the mic/stop glyph (Mini shows its ✓ there); `ring` (0 to 1) draws the level as
// a red ring around the button, Mini's level meter.
function micButton(t, listening, onPress, onRelease, { icon = null, ring = null } = {}) {
  const fill = listening ? t.ansi1 : t.accent;
  const ink = listening ? t.background : t.accent_foreground;
  const glyph = icon ?? (listening ? "mods/voice/stop.svg" : "mods/voice/mic.svg");
  return h_flex()
    .id("mic")
    .flex_none()
    .w(MIC)
    .h(MIC)
    .rounded_full()
    .items_center()
    .justify_center()
    .bg(fill)
    .text_color(ink)
    .cursor_pointer()
    .when(ring !== null, (el) => el.border_2().border_color(tint(t.ansi1, t.popover, 0.25 + 0.75 * ring)))
    .on_mouse_down("left", (_e, cx) => {
      stop(cx);
      onPress(cx);
    })
    .on_mouse_down("right", (_e, cx) => stop(cx))
    .on_mouse_up("left", (_e, cx) => onRelease(cx))
    .child(svg(glyph).size(listening || icon ? 14 : 16).text_color(ink));
}

function targetLabel(t, target, width) {
  return div().id("target").flex_none().max_w(targetMax(width)).truncate().text_size(12).text_color(t.muted).child(`→ ${target}`);
}

// The level meter: four bars whose heights follow the recording's loudness. Height changes ease
// over LEVEL_EASE_MS; there is no platform reduced-motion signal, so motion stays this small.
const BAR_SHAPE = [0.55, 1, 0.8, 0.45];
const BAR_MIN = 3;
const BAR_MAX = 16;
const LEVEL_EASE_MS = 120;
const SLOT = 22;

function levelMeter(t, level, live) {
  const bars = BAR_SHAPE.map((shape, i) =>
    div()
      .id(`bar-${i}`)
      .w(3)
      .h(Math.round(BAR_MIN + (BAR_MAX - BAR_MIN) * level * shape))
      .rounded_full()
      .bg(live ? t.ansi1 : t.muted)
      .transition("height", { duration: LEVEL_EASE_MS, easing: "ease-out" }));
  return h_flex().id("level").flex_none().w(SLOT).h(BAR_MAX).gap(2).items_center().justify_center().children(bars);
}

// The ✓ after a Commit, in the meter's slot so nothing moves.
function committedMark(t) {
  return h_flex().id("committed").flex_none().w(SLOT).h(BAR_MAX).items_center().justify_center()
    .child(svg("mods/voice/check.svg").size(14).text_color(t.ansi2));
}

// ✕ throws away the words not committed yet and stops.
function cancelButton(t, onCancel) {
  return h_flex()
    .id("cancel")
    .flex_none()
    .w(SLOT)
    .h(SLOT)
    .rounded_full()
    .items_center()
    .justify_center()
    .text_color(t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => {
      stop(cx);
      onCancel(cx);
    })
    .child(svg("mods/voice/x.svg").size(12));
}

// The gear on the resting pill opens Voice settings (also the way back to "Show the button when idle").
function settingsButton(t, onSettings) {
  return h_flex()
    .id("settings")
    .flex_none()
    .w(SLOT)
    .h(SLOT)
    .rounded_full()
    .items_center()
    .justify_center()
    .text_color(t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => stop(cx))
    .on_click((_e, cx) => onSettings(cx))
    .child(svg("mods/voice/gear.svg").size(14));
}

// − on the resting pill hides the Capsule (Voice settings' "Show the button when idle" off).
function hideButton(t, onHide) {
  return h_flex()
    .id("hide")
    .flex_none()
    .w(SLOT)
    .h(SLOT)
    .rounded_full()
    .items_center()
    .justify_center()
    .text_color(t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => stop(cx))
    .on_click((_e, cx) => onHide(cx))
    .child(svg("mods/voice/minus.svg").size(14));
}

// "2 waiting for claude · api — focus it to paste": a long Target name is cut, the instruction is kept.
function pendingStrip(t, waiting, onDiscard, width) {
  const amber = t.ansi3;
  return h_flex()
    .id("pending")
    .w(width)
    .h(STRIP_HEIGHT)
    .pl(12)
    .pr(4)
    .gap(8)
    .items_center()
    .rounded_lg()
    .bg(tint(amber, t.popover, 0.16))
    .border_1()
    .border_color(tint(amber, t.popover, 0.55))
    .text_size(12)
    .text_color(t.foreground)
    .child(div().flex_none().w(6).h(6).rounded_full().bg(amber))
    .child(
      h_flex().flex_1().min_w(0).items_center()
        .child(div().id("pending-count").min_w(0).truncate().child(`${waiting.count} waiting for ${waiting.target}`))
        .child(div().flex_none().whitespace_nowrap().text_color(t.muted).child("\u00a0— focus it to paste")),
    )
    .child(
      div()
        .id("discard")
        .flex_none()
        .px(8)
        .h(22)
        .flex()
        .items_center()
        .rounded_md()
        .border_1()
        .border_color(tint(amber, t.popover, 0.55))
        .bg(t.popover)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => {
          stop(cx);
          onDiscard(cx);
        })
        .child("Discard"),
    );
}

/**
 * @param {object} p
 * @param {Record<string, string>} p.t theme() tokens
 * @param {"idle" | "asking" | "listening" | "finishing"} p.phase the Dictation controller's phase
 * @param {string | null} p.target the Target's label while a Dictation runs, e.g. "Claude Code · api"
 * @param {string} p.preview the words of the current Segment heard so far ("" before any)
 * @param {"off" | "starting" | "warm"} [p.engine] the Engine; "starting" while a cold one starts
 * @param {number} [p.level] the level meter, 0 to 1
 * @param {boolean} [p.committed] a Commit just happened: show ✓
 * @param {(cx: any) => void} [p.onCancel] ✕ was pressed
 * @param {{count: number, target: string} | null} p.waiting Pending Segments and their Target's label
 * @param {boolean} p.dimmed idle with focus off an agent
 * @param {string | null} p.shortcut e.g. "⇧⌘Space"
 * @param {object | null} p.setup the controller's setup projection; while set, the Capsule shows setup
 * @param {{onSetUp: Function, onDismiss: Function, onShowSteps: Function}} p.setupActions
 * @param {(cx: any) => void} p.onPress the mic button went down
 * @param {(cx: any) => void} p.onRelease the left button came up anywhere in the window
 * @param {(cx: any) => void} p.onDiscard the Discard button on the Pending strip
 * @param {(cx: any) => void} [p.onSettings] the gear on the resting pill
 * @param {(cx: any) => void} [p.onHide] the − on the resting pill
 * @param {{mini: boolean, width: number | null}} [p.size] from core/capsule.js pillWidth()
 * @param {(size: {width: number, height: number}, cx: any) => void} p.onSize
 */
export function renderCapsule({
  t, phase, target, preview = "", engine = "warm", level = 0, committed = false, waiting = null, dimmed = false,
  shortcut, setup = null, setupActions, onPress, onRelease, onCancel, onDiscard, onSettings, onHide, onSize,
  size = { mini: false, width: 360 },
}) {
  const listening = phase !== "idle";
  const width = size.width ?? 360;
  const base = h_flex()
    .id("capsule")
    .when(!size.mini, (el) => el.w(width))
    .h(HEIGHT)
    .pl(4)
    .pr(14)
    .gap(8)
    .items_center()
    .rounded_full()
    .bg(t.popover)
    .border_1()
    .border_color(t.border)
    .shadow_sm()
    .text_size(13)
    .text_color(t.foreground)
    .when(dimmed, (el) => el.opacity(DIMMED))
    .child(grip(t));
  const inGutter = (body) =>
    div()
      .id("capsule-window")
      .p(CAPSULE_GUTTER)
      .on_size_change((size, cx) => onSize(size, cx))
      // A hold may end with the pointer off the mic, or off the Capsule.
      .on_window_mouse_up("left", (_e, cx) => onRelease(cx))
      .child(waiting && !size.mini ? v_flex().gap(STRIP_GAP).child(body).child(pendingStrip(t, waiting, onDiscard, width)) : body);

  if (setup && phase === "idle") {
    return inGutter(base.pl(4).pr(10).children(setupRow({ t, setup, ...setupActions })));
  }
  // Mini: the grip and the button. Listening turns it red with the level as a ring; ✓ after a Commit.
  if (size.mini) {
    const icon = committed ? "mods/voice/check.svg" : null;
    const ring = phase === "listening" ? level : null;
    return inGutter(base.pr(6).child(micButton(t, listening, onPress, onRelease, { icon, ring })));
  }
  const pill = base.child(micButton(t, listening, onPress, onRelease));
  if (!listening) {
    if (committed) {
      return inGutter(pill.child(committedMark(t)).child(div().id("hint").flex_1().min_w(0).truncate().child("Pasted")));
    }
    const hint = shortcut ? `Hold to talk · ${shortcut}` : "Hold to talk";
    pill.child(div().id("hint").flex_1().min_w(0).truncate().text_color(t.muted).child(hint));
    if (onSettings) pill.pr(6).child(settingsButton(t, onSettings));
    if (onHide) pill.pr(6).child(hideButton(t, onHide));
    return inGutter(pill);
  }

  let status = "Listening…";
  if (phase === "asking") status = "Allow the microphone in the macOS prompt…";
  else if (phase === "finishing") status = "Recognizing…";
  else if (engine === "starting") status = "Starting engine… keep talking";
  const line = preview && phase === "listening"
    ? div().id("preview").flex_1().min_w(0).overflow_hidden().whitespace_nowrap().text_ellipsis_start().text_color(t.foreground).child(preview)
    : div().id("preview").flex_1().min_w(0).truncate().italic().text_color(t.muted).child(status);
  pill.child(committed ? committedMark(t) : levelMeter(t, level, phase === "listening")).child(line);
  if (target) pill.child(targetLabel(t, target, width));
  return inGutter(pill.pr(6).child(cancelButton(t, onCancel)));
}
