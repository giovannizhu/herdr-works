// Thin GPUI adapter for the Paused Pill window shown during a Yield (ADR 0003). All shared
// cross-window Yield state, row reading, pointer hit-testing, and settle timers live in the
// shared Loupe Session (core/loupe-session.js).

import { div } from "gpui-kit";
import * as herdr from "herdr";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import { HUD_HEIGHT } from "./core/overflow.js";
import { session } from "./loupe-session.js";

const PILL_TEXT = 11;
const CLOSE_SIZE = HUD_HEIGHT - 4;

/** The Paused Pill's view; delegates all lifecycle and Yield polling to the shared Loupe Session. */
export class PausedPane {
  constructor() {
    this.paused = session.createPaused();
    this.started = false;
  }

  start(overlayId, cx) {
    this.started = true;
    this.paused.start(overlayId, cx);
  }

  render(t, cx) {
    if (this.started && !herdr.checking?.() && herdr.window?.()) this.paused.startPolling(cx);
    const tr = createTranslator(readSharedLocale(herdr));
    this.paused.noteLocale(tr.locale);
    const chip = div()
      .id("paused-chip")
      .px(5)
      .rounded(3)
      .border_1()
      .border_color(t.border)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      // A click on the chip brings the Loupe back now.
      .on_mouse_down("left", (_event, ecx) => {
        ecx.stop_propagation();
        this.paused.resume();
      })
      .child(tr("paused.label"));
    const close = div()
      .id("paused-close")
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
      .on_mouse_down("left", (_event, ecx) => {
        ecx.stop_propagation();
        this.paused.cancel();
      })
      .child("✕");
    return div()
      .id("translate-paused")
      .size_full()
      .flex()
      .justify_end()
      .on_window_mouse_move((event) => this.paused.pointer(event?.position))
      .on_window_mouse_up("left", (event) => this.paused.pointer(event?.position))
      .on_mouse_down("left", (_event, ecx) => ecx.stop_propagation())
      .child(div()
        .id("paused-pill")
        .h(HUD_HEIGHT)
        .flex()
        .items_center()
        .gap(6)
        .pl(6)
        .rounded(4)
        .bg(t.background)
        .text_size(PILL_TEXT)
        .whitespace_nowrap()
        .child(chip)
        .child(close));
  }

  close() {
    this.started = false;
    this.paused.close();
  }
}
