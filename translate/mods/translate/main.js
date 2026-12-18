// Translate: thin GPUI view entry point for all eight mod roles. Cross-window lifecycle, Yield,
// drag/focus, X-Ray Peek, scroll sync, restart marker, and opener handoffs live in the shared
// Loupe Session (core/loupe-session.js); loupe-view.js draws the Loupe.
//
// Roles (selected by props().role via resolveSurface):
// - launcher (no role): toggles the Loupe and closes itself.
// - "loupe": the floating Loupe window over the Target Terminal.
// - "composer": the Composer window hung on the Loupe's edge (composer-window.js).
// - "gesture": the drag/resize overlay over the main block.
// - "card": the "Expand full translation" popup (expand-card-window.js).
// - "settings": the Settings dialog, or Arbor Settings' Translate tab when `{ embedded: true }`.
// - "marker": the kept restart-marker window when "Reopen after restart" is enabled.
// - "paused": the Paused Pill left where the HUD was during a Yield (yield-window.js).

import { View, div } from "gpui-kit";
import * as herdr from "herdr";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import { SESSION_TIMING, resolveSurface } from "./core/loupe-session.js";
import { ComposerPane, composerOpen, toggleComposer } from "./composer-window.js";
import { CardPane, copiedKey, copyRuns, openCard } from "./expand-card-window.js";
import { session } from "./loupe-session.js";
import { renderLoupe } from "./loupe-view.js";
import { createSettingsDialog } from "./settings-dialog.js";
import { SetupLayers } from "./setup-layers.js";
import { translationView } from "./translation-runtime.js";
import { lookOf, zoomOf } from "./view-kit.js";
import { PausedPane } from "./yield-window.js";

const FADE_IN = { duration: SESSION_TIMING.fadeInDurationMs, easing: "ease-out" };
const FADE_OUT = { duration: SESSION_TIMING.fadeOutMs, easing: "ease-in" };
const SETTLE_EASE = { duration: SESSION_TIMING.settleMs, easing: "ease-out" };

export default class Translate extends View {
  init(_props, cx) {
    const props = herdr.props?.() ?? {};
    const surface = resolveSurface(props);
    this.role = surface.role;
    this.embedded = surface.embedded;
    this.overlay = null;
    this.closed = false;
    this.liveStarted = false;
    this.focusHandle = null;
    this.hoveredPill = null;
    this.hoveredSlot = null;

    this.loupe = this.role === "loupe" ? session.createLoupe(props) : null;
    this.gesture = this.role === "gesture" ? session.createGesture(props) : null;
    this.paused = this.role === "paused" ? new PausedPane() : null;
    this.marker = null;
    this.setup = this.role === "loupe" ? new SetupLayers() : null;
    this.dialog = this.role === "settings" ? createSettingsDialog({ embedded: this.embedded }) : null;
    this.card = null;
    if (this.role === "card") {
      this.card = new CardPane();
      this.card.init(cx);
    }
    this.composer = null;
    if (this.role === "composer") {
      this.composer = new ComposerPane();
      this.composer.init(props);
    }
    this.startLiveRuntime(cx);
  }

  startLiveRuntime(cx) {
    if (this.liveStarted || this.closed) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.liveStarted = true;
    const props = herdr.props?.() ?? {};
    this.overlay = props.overlay ?? null;
    if (this.role === "loupe") {
      this.focusHandle = cx.focus_handle();
      this.loupe.start(this.overlay, { focusHandle: this.focusHandle, cx });
    } else if (this.role === "gesture") {
      this.gesture.start(this.overlay, props);
    } else if (this.role === "card") {
      this.card?.start(this.overlay, cx);
    } else if (this.role === "settings") {
      session.startSettings(this.overlay, { embedded: this.embedded });
      this.dialog?.start(cx);
    } else if (this.role === "marker") {
      this.marker = session.startMarker(this.overlay, cx);
    } else if (this.role === "composer") {
      this.composer?.start(cx);
    } else if (this.role === "paused") {
      this.paused?.start(this.overlay, cx);
    } else {
      session.runLauncher(this.overlay, cx);
    }
  }

  slotActions() {
    return {
      hovered: this.hoveredSlot,
      copied: copiedKey(),
      onHover: (key, on, cx) => this.hoverSlot(key, on, cx),
      onCopy: (slot, cx) => copyRuns(slot.runs, slot.key, cx),
      onExpand: (slot, cx) => {
        // The pointer leaves for the card, and no hover-off arrives, so no Copy strip is left up.
        this.hoveredSlot = null;
        openCard(this.loupe?.projection, slot, zoomOf());
        cx?.notify();
      },
    };
  }

  hoverSlot(key, on, cx) {
    const next = on ? key : this.hoveredSlot === key ? null : this.hoveredSlot;
    if (next === this.hoveredSlot) return;
    this.hoveredSlot = next;
    cx.notify();
  }

  hoverPill(edge, on, cx) {
    const next = on ? edge : this.hoveredPill === edge ? null : this.hoveredPill;
    if (next === this.hoveredPill) return;
    this.hoveredPill = next;
    cx.notify();
  }

  onKey(type, event, cx) {
    if (this.loupe?.onKey(type, event, cx, { editing: Boolean(this.setup?.editing) })) {
      cx.stop_propagation();
    }
  }

  render(cx) {
    this.startLiveRuntime(cx);
    if (this.role === "loupe" && this.liveStarted && !this.closed) this.loupe.startPolling(cx);
    if (this.role === "composer") return this.composer ? this.composer.render(herdr.theme?.() ?? {}, cx) : div().id("translate-idle");
    if (this.role === "paused") return this.paused.render(herdr.theme?.() ?? {}, cx);
    if (this.role === "settings" && this.dialog) return this.dialog.render();
    if (this.role === "card") return this.card.render(herdr.theme?.() ?? {}, lookOf());
    const active = this.role === "loupe" ? this.loupe : this.role === "gesture" ? this.gesture : null;
    const projection = active?.projection ?? null;
    if (!active || !projection) return div().id("translate-idle").size_full();

    const t = herdr.theme?.() ?? {};
    const tr = createTranslator(readSharedLocale(herdr));
    const xray = session.xray();
    if (this.role === "loupe") {
      const handlers = {
        onBodyPress: (event, ecx) => {
          ecx.stop_propagation();
          this.loupe.pressBody(event);
        },
        onPillPress: (edge, event, ecx) => {
          ecx.stop_propagation();
          this.loupe.pressPill(edge, event);
        },
        onPillHover: (edge, on, ecx) => this.hoverPill(edge, on, ecx),
        onWheel: (event, ecx) => {
          ecx.stop_propagation();
          this.loupe.wheel(event, ecx);
        },
        onRefresh: (ecx) => {
          ecx.stop_propagation();
          this.loupe.requestRefresh(ecx);
        },
        onXray: (_event, ecx) => {
          ecx.stop_propagation();
          this.loupe.toggleXray(ecx);
        },
        slotActions: this.slotActions(),
        onSettings: () => session.openSettings(),
        onClose: () => session.closeAll(),
        onChoice: (key, ecx) => this.loupe.choose(key, ecx),
        onJump: (ecx) => this.loupe.jump(ecx),
        onReply: (_event, ecx) => {
          ecx.stop_propagation();
          toggleComposer(projection);
          ecx.notify();
        },
        replyOpen: composerOpen(),
      };
      const layers = this.setup?.layers(t, translationView(), {
        quiet: Boolean(projection.quiet),
        openSettings: () => session.openSettings(),
        tr,
      }) ?? [];
      const loupe = renderLoupe(t, projection, this.loupe.look, handlers, this.hoveredPill, xray, layers, tr)
        .on_key_down((event, ecx) => this.onKey("down", event, ecx))
        .on_key_up((event, ecx) => this.onKey("up", event, ecx))
        .on_window_mouse_move((event) => this.loupe.movePress(event))
        .on_window_mouse_up("left", (_event, ecx) => this.loupe.releasePress(ecx))
        .opacity(this.loupe.fadeIn || this.loupe.leaving ? 0 : 1)
        .transition("opacity", this.loupe.leaving ? FADE_OUT : FADE_IN);
      return this.focusHandle ? loupe.track_focus(this.focusHandle) : loupe;
    }

    // Gesture window: transparent everywhere except the Loupe, which tracks the pointer.
    const frame = projection.frame ?? { y: projection.main?.y ?? 0, height: 0 };
    const top = frame.y - (projection.main?.y ?? 0);
    const idle = {
      onBodyPress: (_e, ecx) => ecx.stop_propagation(),
      onPillPress: (_edge, _e, ecx) => ecx.stop_propagation(),
      onPillHover: () => {},
    };
    let loupe = div().id("gesture-loupe").absolute().left(0).w_full().top(top).h(frame.height);
    if (this.gesture.settling) {
      loupe = loupe.transition("top", SETTLE_EASE).transition("height", SETTLE_EASE);
    }
    const activeEdge = this.gesture.mode === "move" ? null : this.gesture.mode;
    return div()
      .id("translate-gesture")
      .relative()
      .size_full()
      .on_window_mouse_move((event, ecx) => this.gesture.follow(event, ecx))
      .on_window_mouse_up("left", (_event, ecx) => this.gesture.release(ecx))
      .on_mouse_down("left", (_event, ecx) => ecx.stop_propagation())
      .child(loupe.child(renderLoupe(t, projection, this.gesture.look, idle, activeEdge, xray, [], tr)));
  }

  close(_cx) {
    this.closed = true;
    this.loupe?.close();
    this.gesture?.close();
    this.marker?.close();
    this.paused?.close();
    if (this.role === "settings") session.closeSettings(this.overlay);
    if (this.role === "launcher") session.closeLauncher(this.overlay);
    this.setup?.release();
    this.setup = null;
    this.card?.close();
    this.card = null;
    this.dialog?.close();
    this.composer?.close();
    this.composer = null;
  }
}
