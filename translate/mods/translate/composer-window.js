// The Composer window: a keyless frameless window hung under the Loupe (flipped above it near the
// bottom of the window) where the user writes a reply in any language. Opened and closed from
// the Loupe's HUD; the Loupe's poll keeps it on the Loupe's edge. Moving it is close + reopen,
// so the draft and the Composer itself live at module scope.

import { div } from "gpui-kit";
import { Textarea, TextareaState } from "gpui-base";
import * as herdr from "herdr";
import { createComposer } from "./core/composer.js";
import { composerPlace } from "./core/composer-place.js";
import { errorMessage } from "./core/error-text.js";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import { translateReply, translationView } from "./translation-runtime.js";
import { button, lookOf, openFrameless, readViewport, sameRect, spawnThenNotify, zoomOf } from "./view-kit.js";

// 1px border + 7px padding each side, the 14px status line, a 5px gap, and the 48px Preview/Send
// column: 83px of content.
const HEIGHT = 84;
const BOX_HEIGHT = 46;
const LINE_TEXT = 11;
const BUTTON_TEXT = 11.5;

// The text box binds Tab (indent) and Esc itself, ahead of any key handler around it, and only
// reports cmd-enter as a `submit` with `secondary` set. Bindings under the Composer's own key
// context, scoped to the box inside it, take Tab and Esc back.
const KEY_CONTEXT = "TranslateComposer";
const PREVIEW_ACTION = "translate_composer::preview";
const ESCAPE_ACTION = "translate_composer::escape";
let keysBound = false;

function bindKeys(cx) {
  if (keysBound) return;
  try {
    cx.bind_keys([
      { keystroke: "tab", action: PREVIEW_ACTION, context: `${KEY_CONTEXT} > Input` },
      { keystroke: "escape", action: ESCAPE_ACTION, context: `${KEY_CONTEXT} > Input` },
      { keystroke: "tab", action: PREVIEW_ACTION, context: KEY_CONTEXT },
      { keystroke: "escape", action: ESCAPE_ACTION, context: KEY_CONTEXT },
    ]);
    keysBound = true;
  } catch {}
}

const live = {
  open: false,
  id: null, // overlay id of the Composer window
  place: null, // where it was opened, logical px
  focused: false, // whether its text box holds the keyboard
  wantFocus: false, // whether the next Composer window takes the keyboard
  labelMessage: "",
  blockedMenu: null,
};

function agentStatus(terminal) {
  const pane = (herdr.panes?.() ?? []).find((p) => p.terminal === terminal);
  return pane?.status ?? null;
}

const composer = createComposer({
  translate: (request, sleep) => translateReply(request, sleep),
  hc: (args) => herdr.hc(args),
  target: () => {
    const terminal = herdr.focused?.()?.terminal ?? null;
    return { terminal, agentStatus: terminal ? agentStatus(terminal) : null, blockedMenu: live.blockedMenu };
  },
  languages: () => translationView().languages,
});

function placeFor(projection) {
  if (!projection?.frame || projection.quiet?.reason === "not-terminal") return null;
  const windowHeight = (readViewport()?.height ?? 0) / zoomOf();
  return composerPlace({ frame: projection.frame, main: projection.main, windowHeight, height: HEIGHT });
}

function openAt(place) {
  const previous = live.id;
  live.wantFocus = live.focused || live.wantFocus;
  live.place = place;
  live.id = openFrameless(place, { role: "composer", above: place.above });
  if (previous) herdr.closeOverlay(previous);
}

export function composerOpen() {
  return live.open;
}

/** The HUD's Reply toggle. Opening hands the Composer the keyboard. */
export function toggleComposer(projection) {
  if (live.open) {
    closeComposer();
    return;
  }
  const place = placeFor(projection);
  if (!place) return;
  live.open = true;
  live.wantFocus = true;
  syncComposer(projection);
}

/** Keeps the open Composer on the Loupe's edge; called on every Loupe poll. */
export function syncComposer(projection) {
  if (!live.open) return;
  live.labelMessage = projection?.hud?.labelMessage ?? projection?.hud?.label ?? "";
  live.blockedMenu = projection?.blockedMenu ?? null;
  const place = placeFor(projection);
  if (!place) return;
  if (!live.id || !sameRect(place, live.place)) openAt(place);
}

export function closeComposer() {
  live.open = false;
  live.focused = false;
  live.wantFocus = false;
  const id = live.id;
  live.id = null;
  live.place = null;
  if (id) herdr.closeOverlay(id);
}

/** The view half of the Composer window; the mod's view delegates its `composer` role here. */
export class ComposerPane {
  init(props) {
    this.overlay = props?.overlay ?? null;
    this.closed = false;
    this.revision = composer.state().revision;
    const initialTr = createTranslator(readSharedLocale(herdr));
    this.box = TextareaState.new({ placeholder: initialTr("composer.placeholder"), value: composer.state().value, rows: 2 });
    this.box.set_soft_wrap?.(true);
    this.box.on("change", () => composer.edit(this.box?.value?.() ?? ""));
    this.box.on("focus", () => {
      live.focused = true;
    });
    this.box.on("blur", () => {
      if (live.id === this.overlay) live.focused = false;
    });
    // Cmd+Enter reaches us as the box's own submit, flagged secondary; plain Enter stays a newline.
    this.box.on("submit", (event, cx) => {
      if (event?.secondary) this.send(cx);
    });
  }

  start(cx) {
    bindKeys(cx);
    if (live.wantFocus) {
      live.wantFocus = false;
      cx.timer.after(0, () => {
        if (!this.closed) this.box?.focus();
      });
    }
  }

  /** Puts text the Composer replaced (a preview, a restored draft, a cleared box) in the box. */
  syncBox() {
    const state = composer.state();
    if (state.revision === this.revision || !this.box) return;
    this.revision = state.revision;
    this.box.set_value(state.value);
  }

  /** Runs `job(sleep)` in a task; `sleep` is that task's own, so it stays valid across awaits. */
  run(job, cx) {
    cx.notify();
    spawnThenNotify(cx, async (scx) => {
      await job((ms) => scx.sleep(ms));
      if (!this.closed) this.syncBox();
    }, () => this.closed);
  }

  send(cx) {
    if (composer.state().busy) return;
    this.run((sleep) => composer.send(sleep), cx);
  }

  preview(cx) {
    if (composer.state().busy || composer.state().mode === "preview") return;
    this.run((sleep) => composer.preview(sleep), cx);
  }

  back(cx) {
    composer.back();
    this.syncBox();
    cx.notify();
  }

  /** Esc leaves a preview, else folds the Composer and hands the keyboard back to the terminal. */
  escape(cx) {
    if (composer.state().mode === "preview") {
      this.back(cx);
      return;
    }
    const terminal = herdr.focused?.()?.terminal ?? null;
    closeComposer();
    if (terminal) herdr.run("pane.focus", { terminal });
  }

  statusLine(t, state, tr) {
    if (state.busy) return div().text_color(t.muted).child(state.mode === "preview" ? tr("composer.sending") : tr("composer.translating"));
    if (state.error) {
      const reason = state.error.reason;
      let text = tr.msg(errorMessage(reason, translationView().provider));
      if (state.error.stage === "send") text = reason === "no-target" ? tr("composer.noTarget") : tr("composer.notSent", { reason });
      return div().text_color(t.foreground).child(text);
    }
    if (state.mode === "preview") {
      return div().font_family(lookOf().fontFamily).text_color(t.muted)
        .child(tr("composer.previewOf", { source: state.source.replace(/\s+/g, " ").trim() }));
    }
    const label = tr.msg(live.labelMessage);
    return div().text_color(t.muted).child(label ? tr("composer.hintWithTarget", { label }) : tr("composer.hint"));
  }

  render(t, cx) {
    const tr = createTranslator(readSharedLocale(herdr));
    const state = composer.state();
    const preview = state.mode === "preview";
    const font = lookOf().fontFamily;
    const plain = { disabled: state.busy, textSize: BUTTON_TEXT };
    const primary = { ...plain, solid: true };
    const actions = preview
      ? [button(t, "composer-back", tr("composer.back"), (ecx) => this.back(ecx), plain), button(t, "composer-send", tr("composer.send"), (ecx) => this.send(ecx), primary)]
      : [button(t, "composer-preview", tr("composer.preview"), (ecx) => this.preview(ecx), plain), button(t, "composer-send", tr("composer.send"), (ecx) => this.send(ecx), primary)];
    let box = Textarea.new(this.box)
      .flex_1()
      .min_w(0)
      .h(BOX_HEIGHT)
      .px(8)
      .py(4)
      .rounded(6)
      .border_1()
      .border_color(live.focused ? t.accent : (t.input ?? t.border))
      .bg(t.raised)
      .text_size(12)
      .text_color(t.foreground);
    if (preview) box = box.font_family(font);
    return div()
      .id("composer")
      .size_full()
      .px(10)
      .py(7)
      .flex()
      .flex_col()
      .gap(5)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      // Stopped, or the press would drag this frameless window away natively.
      .on_mouse_down("left", (_event, ecx) => ecx.stop_propagation())
      .key_context(KEY_CONTEXT)
      .on_action(PREVIEW_ACTION, (_event, ecx) => this.preview(ecx))
      .on_action(ESCAPE_ACTION, (_event, ecx) => this.escape(ecx))
      .child(div().id("composer-line").h(14).text_size(LINE_TEXT).whitespace_nowrap().overflow_hidden().child(this.statusLine(t, state, tr)))
      .child(div().id("composer-row").flex().flex_row().items_end().gap(7).child(box).child(div().flex().flex_col().gap(4).children(actions)));
  }

  close() {
    this.closed = true;
    this.box?.release?.();
    this.box = null;
    if (live.id === this.overlay) {
      // Closed from outside (a layout switch): forget it, so the next poll reopens it.
      live.id = null;
      live.place = null;
    }
  }
}
