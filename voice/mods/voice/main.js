// Voice: the Capsule, a kind:"window" overlay that mod.json declares (key + keep). It is opened with
// the palette's "Voice: Show Capsule" (mod.open), from Voice settings, never docked into a layout.
// Voice settings is the voice-settings mod (voice ADR 0005); the gear opens it. See RECIPE.md.
import { View, div } from "gpui-kit";
import * as herdr from "herdr";
import {
  CAPSULE_GEN_KEY,
  LAST_OPEN_KEY,
  RECEIVER_KEY,
  actsOnCommands,
  bottomRightAt,
  capsuleHidden,
  keepRightEdge,
  pillWidth,
  capsuleOverlay,
  insideAt,
  isStaleCopy,
  movedCapsule,
  receiverOnClose,
  receiverOnOpen,
  receiverOnRender,
  currentSpot,
  SETUP_STEPS_VIEW,
  settingsOverlay,
  setupStepsOverlay,
  shouldReopenOnClose,
} from "./core/capsule.js";
import { createDictationController } from "./core/dictation.js";
import { withDefaultShortcut } from "./core/keys.js";
import { renderCapsule } from "./capsule-view.js";
import { createHost, writeShared } from "./host.js";
import { saveSettings } from "./setup-host.js";
import { CAPSULE_SIZE_KEY, SHORTCUTS, SHOW_WHEN_IDLE_KEY, shownShortcut } from "./core/settings.js";
import { createStepsScroll, renderSetupSteps } from "./setup-view.js";

// Set once the Capsule has moved itself to the bottom-right; after that Herdr remembers where it was dropped.
const PLACED_KEY = "herdr-works.voice.capsulePlaced";
// When Voice last moved the Capsule back inside the window; another move waits INSIDE_RETRY_MS.
const INSIDE_TRIED_KEY = "herdr-works.voice.insideTriedAt";
const INSIDE_RETRY_MS = 10_000;
// Per Voice shortcut (dictate, capsule): set once Voice has tried to add its default, so a binding the
// person removed stays removed; and the chord Voice settings just saved, shown until keys() reflect it.
const voiceKey = (key) => `herdr-works.voice.${key}`;
// The width the Capsule window last drew at, to keep its right edge when the width changes.
const DRAWN_WIDTH_KEY = "herdr-works.voice.capsuleWidth";
// When Voice last moved the Capsule to keep its right edge; another such move waits EDGE_RETRY_MS.
const EDGE_MOVED_KEY = "herdr-works.voice.edgeMovedAt";
const EDGE_RETRY_MS = 1000;
// The Engine's 10-minute idle stop is checked this often; the check itself runs no program.
const TICK_MS = 30_000;
// While listening the controller is ticked this often; it runs a streaming pass only every
// PREVIEW_INTERVAL_MS and never two at once, so this just keeps the refresh close to that interval.
const LISTEN_TICK_MS = 150;
// close(cx) shares Herdr's 250 ms quit budget with every other mod.
const CLOSE_BUDGET_MS = 150;

// window.viewport_size() lives on the ambient window and throws outside a host call (CONTRIBUTING.md §5.3).
function readViewport() {
  try {
    const size = globalThis.window?.viewport_size?.();
    const width = Number(size?.width);
    const height = Number(size?.height);
    if (width > 0 && height > 0) return { width, height };
  } catch {}
  return null;
}

// The last resort for an error nothing else reported: one toast, never only a log line.
function reportFailure(error) {
  const body = String(error?.message ?? error).split("\n")[0];
  console.log(`voice: ${body}`);
  try {
    herdr.notify({ title: "Voice could not start", body, level: "error" });
  } catch {}
}

// Voice settings' "Show the button when idle" and Capsule size, mirrored from settings.json into shared state.
const SHOW_WHEN_IDLE_SHARED = voiceKey(SHOW_WHEN_IDLE_KEY);
const CAPSULE_SIZE_SHARED = voiceKey(CAPSULE_SIZE_KEY);

// The chord a Voice shortcut shows as now ("⇧⌘Space"), or null when it is not bound.
function shortcutShown(which) {
  const spec = SHORTCUTS[which];
  return shownShortcut({
    keys: herdr.keys(),
    pending: herdr.shared(voiceKey(spec.pending)),
    offered: herdr.shared(voiceKey(spec.offered)) === true,
    action: spec.action,
  }).label;
}

export default class Voice extends View {
  init(_props, cx) {
    this.liveRuntimeStarted = false;
    this.closed = false;
    this.closingOnPurpose = false;
    this.placing = false;
    this.voice = null;
    this.resumed = false;
    this.lastFocus = null;
    // The manual setup steps dialog is a copy of this mod too; it only draws the steps.
    this.stepsDialog = herdr.props()?.view === SETUP_STEPS_VIEW ? herdr.props()?.overlay ?? null : null;
    this.stepsScroll = this.stepsDialog ? createStepsScroll() : null;
    this.micDown = false;
    this.drawn = null;
    this.checkedInside = false;
    this.stale = false;
    // The overlay id names this copy. A copy docked into a layout has none and stays inert.
    this.copy = this.stepsDialog ? null : herdr.props()?.overlay ?? null;
    this.startLiveRuntime(cx);
  }

  // A cold start can run init() before the window attaches, so render() retries until it does
  // (CONTRIBUTING.md §5.4).
  startLiveRuntime(cx) {
    if (this.liveRuntimeStarted || this.closed) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.liveRuntimeStarted = true;
    if (!this.copy) return;
    // A copy opened under an older generation's key (the palette opens mod.json's key; a layout may
    // keep an older one) closes and opens the current generation instead, which replaces any open
    // one in its place. It never claims the receiver, so it stays inert meanwhile.
    if (isStaleCopy(herdr.props(), herdr.shared(CAPSULE_GEN_KEY))) {
      this.stale = true;
      cx.timer.after(0, () => {
        if (!this.closed) this.reopen({ closeSelf: true });
      });
      return;
    }
    writeShared(RECEIVER_KEY, receiverOnOpen(herdr.shared(RECEIVER_KEY), this.copy));
    const host = createHost();
    this.voice = createDictationController({ host, clock: { now: () => Date.now() } });
    // Settings mirror "Show the button when idle" into shared state when changed; a fresh start reads the file.
    cx.spawn(async (cx) => {
      const { showWhenIdle, capsuleSize } = await host.settings();
      writeShared(SHOW_WHEN_IDLE_SHARED, showWhenIdle);
      writeShared(CAPSULE_SIZE_SHARED, capsuleSize);
      if (!this.closed) cx.notify();
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await herdr.nextCommand();
        if (this.closed) return;
        if (command === "toggle" && this.acting()) this.act(this.voice.shortcut(), cx);
        if (command === "capsule" && this.acting()) this.act(this.showWhenIdle(herdr.shared(SHOW_WHEN_IDLE_SHARED) === false), cx);
        cx.notify();
      }
    });
    // Not paused while the window is hidden: the Engine should still stop after 10 idle minutes.
    cx.timer.every(TICK_MS, (cx) => {
      if (!this.closed && this.acting()) this.act(this.voice.tick(), cx);
    });
    // Also redraws when the shown snapshot went stale between ticks (the ✓ after a Commit ends,
    // a pass finished during an earlier tick), idle included. Paused while the window is hidden,
    // unless a Dictation is listening (it still streams and commits).
    cx.timer.every(LISTEN_TICK_MS, (cx) => {
      if (this.closed || !this.acting()) return;
      const listening = this.voice.snapshot().phase === "listening";
      // A Setup Run whose Voice settings dialog closed is carried on here.
      if (!listening) this.voice.watchSetup();
      if (!listening && herdr.window()?.visible === false) return;
      this.refresh(listening ? this.voice.tick() : null, cx);
    });
    cx.spawn(async () => this.offerDefaultShortcut());
  }

  acting() {
    return Boolean(this.voice) && actsOnCommands(herdr.shared(RECEIVER_KEY), this.copy);
  }

  // Re-render now (the phase changed synchronously) and again when the controller's work is done.
  // From render() itself, `now: false`: GPUI rejects cx.notify() while a view renders. Nothing fails
  // silently: an error the controller did not report itself still shows a toast.
  act(work, cx, { now = true } = {}) {
    if (now) cx.notify();
    cx.spawn(async (cx) => {
      try {
        await work;
      } catch (error) {
        reportFailure(error);
      }
      if (!this.closed) cx.notify();
    });
  }

  // Like act(), but re-renders only when what the Capsule would show differs from what it drew
  // last (a new Preview, a Commit, the level meter), not on every tick.
  refresh(work, cx) {
    if (!work) {
      if (JSON.stringify(this.voice.snapshot()) !== this.drawn) cx.notify();
      return;
    }
    cx.spawn(async (cx) => {
      try {
        await work;
      } catch (error) {
        reportFailure(error);
      }
      if (!this.closed && JSON.stringify(this.voice.snapshot()) !== this.drawn) cx.notify();
    });
  }

  // Setup takes minutes; its progress is shared state, and every write there redraws the Capsule.
  setUp(cx) {
    this.act(this.voice.setUp(), cx);
  }

  // Herdr installs nothing from a piece's keys.json, so add each default (⇧⌘Space to dictate,
  // ⌥⇧⌘Space to show or hide the Capsule) to the person's file once.
  async offerDefaultShortcut() {
    for (const spec of Object.values(SHORTCUTS)) {
      const offered = voiceKey(spec.offered);
      if (herdr.shared(offered) === true) continue;
      writeShared(offered, true);
      const file = `${herdr.appHome()}/keys.json`;
      const text = await herdr.readTextFile(file);
      const next = withDefaultShortcut(text, herdr.keys(), spec);
      if (next) await herdr.writeTextFile(file, next, text).catch(() => {});
    }
  }

  // The − button and the show-or-hide shortcut: Voice settings' "Show the button when idle". Hidden,
  // the window stays open, so the dictation shortcut still works and shows the Capsule while it runs.
  async showWhenIdle(on) {
    writeShared(SHOW_WHEN_IDLE_SHARED, on);
    await saveSettings({ showWhenIdle: on });
  }

  hide(cx) {
    this.act(this.showWhenIdle(false), cx);
    const dictate = shortcutShown("dictate");
    const capsule = shortcutShown("capsule");
    const parts = [dictate && `${dictate} still dictates.`, capsule ? `${capsule} shows it again.` : "Voice settings shows it again."];
    herdr.notify({ title: "Capsule hidden", body: parts.filter(Boolean).join(" "), level: "info" });
  }

  // Render runs on every live change, focus included; pass on only a change of focused terminal.
  syncFocus(cx) {
    if (!this.resumed) {
      this.resumed = true;
      this.act(this.voice.resume(), cx, { now: false });
    }
    const terminal = herdr.focused()?.terminal ?? null;
    if (terminal === this.lastFocus) return;
    this.lastFocus = terminal;
    this.act(this.voice.focusChanged(), cx, { now: false });
  }

  // First open only: mod.open centres the window, so move it to the bottom-right once. It closes and
  // reopens, because opening the same key again keeps the open window's spot.
  placeOnce(size, cx) {
    if (!this.copy || this.placing || this.closed || herdr.shared(PLACED_KEY) === true) return;
    const at = bottomRightAt({ viewport: readViewport(), zoom: Number(herdr.settings()?.zoom) || 1, size });
    if (!at) return;
    this.placing = true;
    cx.timer.after(0, () => {
      if (this.closed) return;
      writeShared(PLACED_KEY, true);
      this.reopen({ at, closeSelf: true });
    });
  }

  // Every open, once placed: the copy reads the spot Herdr remembers for its key (windows.json, read only): when the Capsule would not fit (a
  // smaller window, a wider Capsule), it opens the next generation, a key Herdr remembers nothing
  // for, at the spot just inside. The shared guard stops a reopen loop should that ever misfire.
  keepInside(size, cx) {
    if (!this.copy || this.checkedInside || this.placing || this.closed || herdr.shared(PLACED_KEY) !== true) return;
    this.checkedInside = true;
    const current = herdr.shared(CAPSULE_GEN_KEY);
    const viewport = readViewport();
    const zoom = Number(herdr.settings()?.zoom) || 1;
    cx.spawn(async () => {
      const text = await herdr.readTextFile(`${herdr.appHome()}/windows.json`).catch(() => null);
      const at = insideAt({ spot: currentSpot(text, current), viewport, zoom, size });
      const triedAt = herdr.shared(INSIDE_TRIED_KEY);
      if (!at || this.closed || (typeof triedAt === "number" && Date.now() - triedAt < INSIDE_RETRY_MS)) return;
      writeShared(INSIDE_TRIED_KEY, Date.now());
      writeShared(CAPSULE_GEN_KEY, movedCapsule(current, at));
      this.reopen({ closeSelf: true });
    });
  }

  // A new Capsule size (or setup and words waiting in Mini, which draw wider) changes the window's
  // width, and a window grows and shrinks from its top-left corner: move it to keep its right edge.
  // Only while idle, since a move opens a new copy. Returns true when it moved.
  keepEdge(size, idle, cx) {
    if (!this.copy || this.placing || this.closed || herdr.shared(PLACED_KEY) !== true) return false;
    const from = herdr.shared(DRAWN_WIDTH_KEY);
    if (from === size.width) return false;
    if (!idle) return false;
    writeShared(DRAWN_WIDTH_KEY, size.width);
    if (!(from > 0)) return false;
    const movedAt = herdr.shared(EDGE_MOVED_KEY);
    if (typeof movedAt === "number" && Date.now() - movedAt < EDGE_RETRY_MS) return false;
    const current = herdr.shared(CAPSULE_GEN_KEY);
    this.placing = true;
    cx.spawn(async () => {
      const text = await herdr.readTextFile(`${herdr.appHome()}/windows.json`).catch(() => null);
      const at = keepRightEdge({ spot: currentSpot(text, current), from, to: size.width });
      if (!at || this.closed) {
        this.placing = false;
        return;
      }
      writeShared(EDGE_MOVED_KEY, Date.now());
      writeShared(CAPSULE_GEN_KEY, movedCapsule(current, at));
      this.reopen({ closeSelf: true });
    });
    return true;
  }

  reopen({ at = null, closeSelf = false } = {}) {
    herdr.setShared(LAST_OPEN_KEY, Date.now());
    if (closeSelf) {
      this.closingOnPurpose = true;
      herdr.closeOverlay(this.copy);
    }
    herdr.openOverlay(capsuleOverlay({ current: herdr.shared(CAPSULE_GEN_KEY), at }));
  }

  // A shared write, at most one openOverlay, and the recorder's stop (an exec, which goes out even
  // as Herdr quits), bounded to stay inside Herdr's 250 ms quit budget. The Engine keeps running
  // across a layout switch; its watchdog ends it when Herdr quits.
  async close(cx) {
    this.closed = true;
    this.stepsScroll?.release?.();
    if (!this.copy) return;
    const ending = this.voice?.close();
    writeShared(RECEIVER_KEY, receiverOnClose(herdr.shared(RECEIVER_KEY), this.copy));
    // A layout switch closes windows and a kept one only returns with the layout it was opened in,
    // so carry the Capsule into the next layout (voice ADR 0002).
    const lastOpenAt = herdr.shared(LAST_OPEN_KEY);
    if (shouldReopenOnClose({ closingOnPurpose: this.closingOnPurpose, lastOpenAt, now: Date.now() })) {
      try {
        this.reopen();
      } catch {}
    }
    if (ending) await Promise.race([ending.catch(() => {}), new Promise((resolve) => cx.timer.after(CLOSE_BUDGET_MS, resolve))]);
  }

  render(cx) {
    if (!this.liveRuntimeStarted && !herdr.checking?.() && herdr.window()) this.startLiveRuntime(cx);
    const t = herdr.theme();
    if (this.stepsDialog) return renderSetupSteps({ t, scroll: this.stepsScroll, onClose: () => herdr.closeOverlay(this.stepsDialog) });
    if (!this.copy) {
      return div()
        .id("docked")
        .p(12)
        .text_size(12)
        .text_color(t.muted)
        .child("Voice runs as a floating Capsule. Open it from the command palette: Voice: Show Capsule.");
    }
    if (this.stale) return div().id("stale").size(0);
    if (this.liveRuntimeStarted) writeShared(RECEIVER_KEY, receiverOnRender(herdr.shared(RECEIVER_KEY), this.copy));
    // A second Capsule window stays empty, so exactly one Capsule shows and reacts.
    if (!this.acting()) return div().id("inactive").size(0);
    this.syncFocus(cx);
    const snapshot = this.voice.snapshot();
    this.drawn = JSON.stringify(snapshot);
    const { phase, target, preview, engine, level, committed, waiting, dimmed, setup } = snapshot;
    // With "Show the button when idle" off the window stays open, empty, and the shortcut still works.
    const showWhenIdle = herdr.shared(SHOW_WHEN_IDLE_SHARED) !== false;
    if (capsuleHidden({ showWhenIdle, phase, setup, waiting, committed })) return div().id("hidden").size(0);
    return renderCapsule({
      t,
      phase,
      target,
      setup,
      setupActions: {
        onSetUp: (cx) => this.setUp(cx),
        onDismiss: (cx) => {
          this.voice.dismissSetup();
          cx.notify();
        },
        onShowSteps: () => herdr.openOverlay(setupStepsOverlay()),
      },
      preview,
      engine,
      level,
      committed,
      onCancel: (cx) => this.act(this.voice.cancel(), cx),
      waiting,
      dimmed,
      // The chord Voice settings just saved shows at once, before Herdr's keys() catch up.
      shortcut: shortcutShown("dictate"),
      onPress: (cx) => {
        this.micDown = true;
        this.act(this.voice.press(), cx);
      },
      // The mic's own release and the window-wide one both arrive; only the first counts.
      onRelease: (cx) => {
        if (!this.micDown) return;
        this.micDown = false;
        this.act(this.voice.release(), cx);
      },
      onDiscard: (cx) => this.act(this.voice.discardPending(), cx),
      onSettings: () => herdr.openOverlay(settingsOverlay()),
      onHide: (cx) => this.hide(cx),
      size: pillWidth({ size: herdr.shared(CAPSULE_SIZE_SHARED), setup, waiting }),
      onSize: (size, cx) => {
        if (herdr.shared(PLACED_KEY) !== true) writeShared(DRAWN_WIDTH_KEY, size.width);
        this.placeOnce(size, cx);
        if (this.keepEdge(size, phase === "idle", cx)) return;
        this.keepInside(size, cx);
      },
    });
  }
}
