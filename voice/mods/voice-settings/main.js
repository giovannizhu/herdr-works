// Voice settings: the first place to start with Voice (voice ADR 0005). Opened from the palette's
// "Voice: Settings" (mod.open, which needs no Capsule), as Arbor Settings' Voice tab
// (props.embedded: Arbor draws the header and the close button), or from the Capsule's gear. It sets
// Voice up, chooses the speech model, records the shortcut and shows the Capsule; it runs no
// Dictation. See RECIPE.md.
import { View, div } from "gpui-kit";
import * as herdr from "herdr";
import { createSettingsPanel } from "./settings-view.js";

// close(cx) shares Herdr's 250 ms quit budget with every other mod.
const CLOSE_BUDGET_MS = 150;

export default class VoiceSettings extends View {
  init(_props, cx) {
    this.liveRuntimeStarted = false;
    this.closed = false;
    this.panel = null;
    // Embedded may carry an overlay id too, so it is decided first.
    const props = herdr.props() ?? {};
    this.embedded = props.embedded === true;
    this.overlay = this.embedded ? null : props.overlay ?? null;
    this.startLiveRuntime(cx);
  }

  // The panel reads files and runs exec, so it waits for the window
  // (CONTRIBUTING.md §5.4); render() retries until a cold start attaches it.
  startLiveRuntime(cx) {
    if (this.liveRuntimeStarted || this.closed) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.liveRuntimeStarted = true;
    const overlay = this.overlay;
    this.panel = createSettingsPanel({ cx, embedded: this.embedded, close: overlay ? () => herdr.closeOverlay(overlay) : null });
  }

  // Saves a Vocabulary still waiting for its debounce, bounded to stay inside the quit budget. A
  // Setup Run this dialog drives keeps going: the Capsule (or the next Voice settings) adopts it.
  async close(cx) {
    this.closed = true;
    const saving = this.panel?.dispose();
    if (saving) await Promise.race([saving, new Promise((resolve) => cx.timer.after(CLOSE_BUDGET_MS, resolve))]);
  }

  render(cx) {
    if (!this.liveRuntimeStarted && !herdr.checking?.() && herdr.window()) this.startLiveRuntime(cx);
    return this.panel ? this.panel.render() : div().id("voice-settings-waiting").size_full().bg(herdr.theme().popover);
  }
}
