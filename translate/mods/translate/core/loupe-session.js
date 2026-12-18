// Loupe Session: owns cross-window Loupe, Gesture, Restart Marker, and Paused Pill lifecycle
// state and transitions behind an injected Herdr host seam (ADR 0003). GPUI-free.

import { project } from "./loupe-engine.js";
import { HUD_HEIGHT, HUD_TOP, TEXT_RIGHT_INSET } from "./overflow.js";
import { planReply, runReply } from "./reply.js";
import { READ_LIMIT, readParagraphs, readWindow, rowText } from "./segmenter.js";
import { restoreOnStart, topOffsetFor, wantsRestartMarker } from "./settings.js";
import { YIELD_TIMING, ownMove, pointerActivity, screenView, settle, shown, watch, yieldTo } from "./yield.js";

export { YIELD_TIMING };

export const ARBOR_SETTINGS_OVERLAY_MODE = "arbor-settings-tab";

// How far (Loupe px) the pointer moves, with the button held, before a press becomes a drag.
export const DRAG_SLOP = 4;

export const SESSION_TIMING = {
  pollMs: 100,
  wheelFollowMs: 20,
  settleMs: 180,
  settleReopenBufferMs: 20,
  fadeOutMs: 90,
  fadeInDelayMs: 30,
  fadeInDurationMs: 160,
  markerSettleMs: 400,
  textRefreshMs: 500,
};

export const PILL_LAYOUT = {
  width: 108,
  rightInset: TEXT_RIGHT_INSET,
  height: HUD_HEIGHT,
  topInset: HUD_TOP,
};

const MARKER_KEY = "herdr-works.translate.restart-marker";
const MARKER_SIZE = 2;
const RECT_TOLERANCE = 0.5;
const RESETTLE_TOLERANCE = 0.5;
const DEFAULT_FONT = "JetBrains Mono";
const DEFAULT_FONT_SIZE = 14;
const DEFAULT_DIALOG_SIZE = { width: 520, height: 600 };
// Rows read on an alternate screen when the Loupe has not measured the screen yet.
const FALLBACK_SCREEN_ROWS = 60;
const ROWS_PER_WHEEL_LINE = 3;
const MAX_PAGE_KEYS = 3;

function wheelLines(event, rowHeight, carry = 0, speed = 1) {
  const factor = Number(speed) > 0 ? Number(speed) : 1;
  const deviceLines = Number(event?.delta_lines?.y);
  const pixels = Number(event?.delta?.y);
  let delta = null;
  if (Number.isFinite(deviceLines) && deviceLines !== 0) delta = -deviceLines * ROWS_PER_WHEEL_LINE * factor;
  else if (Number.isFinite(pixels) && rowHeight > 0) delta = (-pixels / rowHeight) * factor;
  if (delta === null) return { lines: 0, carry };
  const total = carry + delta;
  const lines = Math.trunc(total);
  return { lines: lines === 0 ? 0 : lines, carry: Math.round((total - lines) * 1e6) / 1e6 };
}

function pageKeys(lines, pending, screenRows) {
  const step = Math.max(1, Math.floor(screenRows / 2));
  const total = pending + lines;
  const pages = Math.trunc(total / step);
  const count = Math.min(Math.abs(pages), MAX_PAGE_KEYS);
  const keys = Array.from({ length: count }, () => (pages < 0 ? "pageup" : "pagedown"));
  return { keys, pending: count < Math.abs(pages) ? 0 : total - pages * step };
}

function pressMove(press, event, zoom = 1) {
  if (!press) return "none";
  if (!event?.pressed_button) return "release";
  const scale = zoom > 0 ? zoom : 1;
  const dx = Math.abs((event.position?.x ?? press.x) - press.x) / scale;
  const dy = Math.abs((event.position?.y ?? press.y) - press.y) / scale;
  return Math.max(dx, dy) >= DRAG_SLOP ? "drag" : "hold";
}

function shouldReadRows({ key, lastKey, lastReadAt, now, altScreen, refresh }) {
  if (refresh || altScreen || key !== lastKey) return true;
  return now - lastReadAt >= SESSION_TIMING.textRefreshMs;
}

/** `{ role, embedded }` for an instance opened with `props`; no role means the launcher. */
export function resolveSurface(props) {
  const embedded = props?.embedded === true || props?.overlayMode === ARBOR_SETTINGS_OVERLAY_MODE;
  if (embedded) return { role: "settings", embedded: true };
  const role = typeof props?.role === "string" && props.role ? props.role : "launcher";
  return { role, embedded: false };
}

function zoomOf(settings) {
  const zoom = Number(settings?.zoom);
  return zoom > 0 ? zoom : 1;
}

function lookOf(settings) {
  return {
    fontFamily: typeof settings?.font_family === "string" ? settings.font_family : DEFAULT_FONT,
    fontSize: Number(settings?.font_size) > 0 ? Number(settings.font_size) : DEFAULT_FONT_SIZE,
  };
}

function sameRect(a, b) {
  return Boolean(a && b) && ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= RECT_TOLERANCE);
}

function sameWindow(a, b) {
  const flat = (w) => (w?.at ? { x: w.at.x, y: w.at.y, width: w.width, height: w.height } : null);
  return sameRect(flat(a), flat(b));
}

function resettle(rect, projection) {
  const settled = projection?.settled;
  if (!rect || !settled || !(settled.height > 0)) return null;
  const off = Math.abs(settled.top - rect.top) > RESETTLE_TOLERANCE
    || Math.abs(settled.height - rect.height) > RESETTLE_TOLERANCE;
  return off ? { top: settled.top, height: settled.height } : null;
}

function idleKeys() {
  return { peek: false, sticky: false, xray: false };
}

function withXray(state) {
  return { ...state, xray: Boolean(state.peek || state.sticky) };
}

function loupeKey(state, event, context = {}) {
  const current = state ?? idleKeys();
  if (context.editing) return { state: current, action: null, handled: false };
  if (event?.type === "down" && event.keystroke === "escape") {
    return { state: withXray({ ...current, peek: false }), action: context.target ? "release" : "close", handled: true };
  }
  if (event?.keystroke === "space") {
    return { state: withXray({ ...current, peek: event.type === "down" }), action: null, handled: true };
  }
  return { state: current, action: null, handled: false };
}

function toggleXrayState(state) {
  const current = state ?? idleKeys();
  return withXray({ ...current, sticky: !current.sticky });
}

function findFocusedPane(focus, panes) {
  const list = Array.isArray(panes) ? panes : [];
  return list.find((p) => focus?.pane && p.pane === focus.pane)
    ?? list.find((p) => focus?.terminal && p.terminal === focus.terminal)
    ?? null;
}

export function createLoupeSession(host) {
  const mod = host.mod ?? "translate";
  const nowOf = () => (typeof host.now === "function" ? host.now() : Date.now());
  const runtime = host.runtime;

  // Shared cross-window state (ADR 0003): lives at module scope in production so Loupe, Gesture,
  // Restart Marker, Settings, and Paused Pill windows share one authoritative session.
  const live = {
    loupes: new Set(),
    gesture: null,
    rect: null,
    rowHeights: {},
    focused: false,
    keys: idleKeys(),
    settings: null,
    marker: null,
    fingerprints: {},
    jumpPending: false,
    yieldMachine: shown(),
    yieldRect: null,
    yieldScreenRows: 0,
  };

  function isLoupeOpen() {
    return live.loupes.size > 0 || Boolean(live.gesture);
  }

  function readRows(terminal, scroll, screenRows) {
    try {
      let total = scroll?.total;
      if (!scroll) total = host.terminalRows(terminal, 0, 1)?.total;
      if (!Number.isFinite(total)) return null;
      const span = readWindow(scroll, total, screenRows);
      if (scroll) return readParagraphs((from, count) => host.terminalRows(terminal, from, count), span, { total });
      const read = host.terminalRows(terminal, span.from, span.count);
      return read ? { from: span.from, total: read.total, rows: read.rows } : null;
    } catch {
      return null;
    }
  }

  function translationInputs() {
    const tv = runtime.translationView();
    return {
      translations: tv.translations,
      languages: tv.languages,
      protectedTerms: tv.protectedTerms,
      unfolded: tv.unfolded,
      error: tv.error,
      sending: runtime.isSending,
      cost: {
        loaded: tv.loaded,
        hasCredentials: tv.hasCredentials,
        manualOnly: tv.manualOnly,
        usage: tv.usage,
      },
    };
  }

  function gatherSnapshot(rect, rows, extra = null) {
    const focus = host.focused?.() ?? null;
    const panes = host.panes?.() ?? [];
    const pane = findFocusedPane(focus, panes);
    return {
      layout: host.layout?.() ?? null,
      layoutOptions: host.layoutOptions?.() ?? {},
      viewport: host.viewport?.() ?? null,
      settings: host.settings?.() ?? {},
      focus,
      panes,
      scroll: pane?.scroll ?? null,
      rows,
      loupe: rect,
      rowHeights: live.rowHeights,
      topOffsetAdjustPx: topOffsetFor(runtime.currentSettings(), runtime.activeLayoutName()),
      agentStatus: pane?.status ?? null,
      now: nowOf(),
      fingerprints: live.fingerprints,
      ...translationInputs(),
      ...(extra ?? {}),
    };
  }

  function openFrameless(rect, props, zoom = zoomOf(host.settings?.())) {
    return host.openOverlay({
      mod,
      kind: "window",
      frame: "none",
      at: { x: rect.x * zoom, y: rect.y * zoom },
      width: rect.width,
      height: rect.height,
      props,
    });
  }

  function rowTexts(terminal, from, count) {
    if (!(count > 0)) return null;
    const read = host.terminalRows(terminal, Math.max(0, from), Math.min(count, READ_LIMIT));
    return read?.rows?.map(rowText) ?? null;
  }

  function readYieldView(terminal, scroll, screenRows, withRows = true) {
    if (!terminal) return screenView(null, scroll, null);
    try {
      if (scroll) return screenView(terminal, scroll, withRows ? rowTexts(terminal, scroll.offset, scroll.len) : null);
      const rows = screenRows > 0 ? screenRows : FALLBACK_SCREEN_ROWS;
      const total = host.terminalRows(terminal, 0, 1)?.total ?? 0;
      return screenView(terminal, null, rowTexts(terminal, total - rows, rows));
    } catch {
      return screenView(terminal, scroll, null);
    }
  }

  function movedUnderLoupe(terminal, scroll, screenRows, now) {
    const step = watch(live.yieldMachine, readYieldView(terminal, scroll, screenRows, false), now);
    live.yieldMachine = step.state;
    return step.yield;
  }

  function noteOwnMove() {
    live.yieldMachine = ownMove(live.yieldMachine, nowOf());
  }

  function openPaused(projection, reason) {
    const win = projection?.window;
    if (!win?.at) return null;
    const zoom = zoomOf(host.settings?.());
    const focus = host.focused?.() ?? null;
    const terminal = focus?.terminal ?? null;
    const pane = findFocusedPane(focus, host.panes?.());
    live.yieldScreenRows = projection.screenRows ?? 0;
    live.yieldMachine = yieldTo(
      live.yieldMachine,
      reason,
      readYieldView(terminal, pane?.scroll ?? null, live.yieldScreenRows, true),
      nowOf(),
    );
    live.yieldRect = { x: win.at.x, y: win.at.y, width: win.width * zoom, height: win.height * zoom };
    const x = win.at.x / zoom + win.width - PILL_LAYOUT.rightInset - PILL_LAYOUT.width;
    const id = openFrameless(
      { x, y: win.at.y / zoom + PILL_LAYOUT.topInset, width: PILL_LAYOUT.width, height: PILL_LAYOUT.height },
      { role: "paused" },
      zoom,
    );
    if (id) live.loupes.add(id);
    return id;
  }

  function insideYieldRect(position) {
    const r = live.yieldRect;
    return Boolean(r && position)
      && position.x >= r.x && position.x < r.x + r.width
      && position.y >= r.y && position.y < r.y + r.height;
  }

  function openLoupe(projection, fadeIn = false) {
    const win = projection?.window;
    if (!win) return null;
    const id = host.openOverlay({
      mod,
      kind: "window",
      frame: "none",
      at: win.at,
      width: win.width,
      height: win.height,
      props: { role: "loupe", at: win.at, width: win.width, height: win.height, fadeIn },
    });
    if (id) live.loupes.add(id);
    return id;
  }

  function openFresh(fadeIn = false) {
    const snapshot = gatherSnapshot(live.rect, null);
    let projection = project(snapshot);
    if (projection.frame) live.rect = { top: projection.frame.y - projection.main.y, height: projection.frame.height };
    const settled = resettle(live.rect, projection);
    if (settled) {
      live.rect = settled;
      snapshot.loupe = settled;
      projection = project(snapshot);
    }
    return openLoupe(projection, fadeIn);
  }

  /**
   * Centralizes opener-close hold/release handoffs across every overlay replacement so Herdr
   * never drops a new Loupe's fetches when its opener closes.
   */
  function handoffToLoupe(openerId, openFn, { closeOpener = true } = {}) {
    if (openerId) runtime.holdOpener(openerId);
    const id = openFn();
    if (closeOpener && openerId) host.closeOverlay(openerId);
    return id;
  }

  function syncMarker() {
    if (!runtime.translationView().loaded) return;
    const wanted = wantsRestartMarker(runtime.currentSettings(), { loupeOpen: isLoupeOpen() });
    if (wanted && !live.marker) {
      live.marker = host.openOverlay({
        mod,
        kind: "window",
        frame: "none",
        key: MARKER_KEY,
        keep: true,
        at: { x: 0, y: 0 },
        width: MARKER_SIZE,
        height: MARKER_SIZE,
        props: { role: "marker" },
      });
    } else if (!wanted && live.marker) {
      host.closeOverlay(live.marker);
      live.marker = null;
    }
  }

  function closeAll() {
    if (live.marker) host.closeOverlay(live.marker);
    live.marker = null;
    live.focused = false;
    live.keys = idleKeys();
    for (const id of [...live.loupes]) host.closeOverlay(id);
    live.loupes.clear();
    if (live.gesture) host.closeOverlay(live.gesture);
    live.gesture = null;
    host.closeCard?.();
    host.closeComposer?.();
    live.yieldMachine = shown();
    live.yieldRect = null;
  }

  function runLauncher(overlayId, cx) {
    if (isLoupeOpen()) {
      closeAll();
    } else {
      handoffToLoupe(overlayId, () => openFresh(false), { closeOpener: false });
    }
    host.after(cx, 0, () => {
      if (overlayId) host.closeOverlay(overlayId);
    });
  }

  function closeLauncher(overlayId) {
    runtime.releaseOpener(overlayId);
  }

  function openSettings() {
    if (live.settings) return;
    const size = host.dialogSize ?? DEFAULT_DIALOG_SIZE;
    live.settings = host.openOverlay({
      mod,
      kind: "dialog",
      width: size.width,
      height: size.height,
      props: { role: "settings" },
    });
  }

  function startSettings(overlayId, { embedded = false } = {}) {
    if (!embedded && overlayId) live.settings = overlayId;
  }

  function closeSettings(overlayId) {
    runtime.releaseOpener(overlayId);
    if (overlayId && live.settings === overlayId) live.settings = null;
  }

  function startMarker(overlayId, cx) {
    if (overlayId) live.marker = overlayId;
    let closed = false;
    const timer = host.after(cx, SESSION_TIMING.markerSettleMs, () => {
      runtime.whenLoaded().then(() => {
        if (closed) return;
        const { openLoupe: reopen, keepMarker } = restoreOnStart(runtime.currentSettings(), { loupeOpen: isLoupeOpen() });
        if (reopen && !keepMarker) {
          if (live.marker === overlayId) live.marker = null;
          handoffToLoupe(overlayId, () => openFresh(false), { closeOpener: true });
          return;
        }
        if (reopen) openFresh(false);
        if (!keepMarker && overlayId) {
          if (live.marker === overlayId) live.marker = null;
          host.closeOverlay(overlayId);
        }
      });
    });
    return {
      close() {
        closed = true;
        timer?.cancel?.();
        runtime.releaseOpener(overlayId);
        if (overlayId && live.marker === overlayId) live.marker = null;
      },
    };
  }

  function createLoupe(props = {}) {
    const instance = {
      overlayId: props?.overlay ?? null,
      props: { ...(props ?? {}) },
      closed: false,
      poll: null,
      projection: null,
      signature: "",
      rows: null,
      readKey: "",
      readAt: 0,
      refresh: false,
      wheelCarry: 0,
      pagePending: 0,
      focusHandle: null,
      hadFocus: false,
      fadeIn: Boolean(props?.fadeIn),
      leaving: false,
      pending: null,
      look: null,

      start(overlayId, { focusHandle = null, cx } = {}) {
        if (overlayId) {
          this.overlayId = overlayId;
          live.loupes.add(overlayId);
        }
        this.focusHandle = focusHandle;
        if (live.focused) host.after(cx, 0, () => this.takeKeyboard());
        if (this.fadeIn) {
          host.after(cx, SESSION_TIMING.fadeInDelayMs, (tcx) => {
            if (this.closed) return;
            this.fadeIn = false;
            host.notify?.(tcx);
          });
        }
        this.tick(cx);
        this.startPolling(cx);
      },

      startPolling(cx) {
        if (this.poll || this.closed || host.windowVisible?.() === false) return;
        this.poll = host.every(cx, SESSION_TIMING.pollMs, (timerCx) => this.tick(timerCx));
      },

      stopPolling() {
        this.poll?.cancel?.();
        this.poll = null;
      },

      tick(cx) {
        if (this.closed || this.leaving) return;
        if (host.windowVisible?.() === false) {
          this.stopPolling();
          return;
        }
        this.watchFocus(cx);
        const settings = host.settings?.() ?? {};
        const focus = host.focused?.() ?? null;
        const terminal = focus?.terminal ?? null;
        const snapshot = gatherSnapshot(live.rect, null);
        const scroll = snapshot.scroll;
        const key = JSON.stringify([terminal, Boolean(scroll), scroll?.total, scroll?.offset, scroll?.len, this.projection?.screenRows]);
        const now = nowOf();
        if (!live.gesture && movedUnderLoupe(terminal, scroll, this.projection?.screenRows ?? 0, now)) {
          if (!this.projection) this.projection = project(snapshot);
          this.stepAside("moved", cx);
          return;
        }
        if (!terminal) {
          this.rows = null;
        } else if (shouldReadRows({ key, lastKey: this.readKey, lastReadAt: this.readAt, now, altScreen: !scroll, refresh: this.refresh })) {
          this.rows = readRows(terminal, scroll, this.projection?.screenRows ?? 0);
          this.readKey = key;
          this.readAt = now;
        }
        this.refresh = false;
        snapshot.rows = terminal ? this.rows : null;
        runtime.ensureLoaded();
        let projection = project(snapshot);
        if (projection.measured) live.rowHeights[projection.measured.key] = projection.measured.rowHeight;
        live.fingerprints = projection.fingerprints ?? {};
        if (live.jumpPending && !live.gesture) {
          const rect = projection.blockedJump?.rect;
          if (rect || !projection.hud?.blockedOutside) live.jumpPending = false;
          if (rect) {
            live.rect = rect;
            snapshot.loupe = rect;
            projection = project(snapshot);
          }
        }
        const settled = live.gesture ? null : resettle(live.rect, projection);
        if (settled) {
          live.rect = settled;
          snapshot.loupe = settled;
          projection = project(snapshot);
        }
        this.projection = projection;
        host.syncComposer?.(projection);
        if (!projection.quiet) runtime.dispatch(projection.work, cx, instance);
        runtime.markShown(projection.shown);
        runtime.maybeSaveCache(now);
        syncMarker();
        this.look = lookOf(settings);
        if (projection.window && !sameWindow(projection.window, this.props)) {
          handoffToLoupe(this.overlayId, () => openLoupe(projection, false), { closeOpener: true });
          return;
        }
        const tv = runtime.translationView();
        const signature = JSON.stringify([
          projection.slots, projection.quiet, projection.hud, projection.rowHeight, this.look,
          Boolean(host.composerOpen?.()), tv.loaded, tv.hasCredentials, tv.error, tv.usage.overCap,
          tv.manualOnly, projection.work.length, host.sharedLocale?.() ?? "en", ...(host.setupSignature?.() ?? []),
        ]);
        if (signature !== this.signature) {
          this.signature = signature;
          host.notify?.(cx);
        }
      },

      requestRefresh(cx) {
        this.refresh = true;
        this.tick(cx);
      },

      wheel(event, cx) {
        const projection = this.projection;
        const terminal = host.focused?.()?.terminal;
        if (!terminal || !projection || projection.quiet) return;
        const speed = host.settings?.()?.terminal_scroll_speed;
        const { lines, carry } = wheelLines(event, projection.rowHeight, this.wheelCarry, speed);
        this.wheelCarry = carry;
        if (!lines) return;
        try {
          if (projection.hud?.altScreen) {
            const paged = pageKeys(lines, this.pagePending, projection.screenRows);
            this.pagePending = paged.pending;
            if (!paged.keys.length) return;
            for (const keys of paged.keys) host.run?.("terminal.send_key", { keys, terminal });
          } else {
            host.run?.("terminal.scroll", { lines, terminal });
          }
        } catch {
          return;
        }
        this.stepAside("wheel", cx);
      },

      choose(key, cx) {
        const terminal = host.focused?.()?.terminal ?? null;
        const { steps } = planReply({ choice: key, agentStatus: this.projection?.hud?.status ?? null, terminal });
        if (!steps.length) return;
        host.spawn?.(cx, async ({ sleep }) => {
          try {
            await runReply(steps, { hc: (args) => host.hc(args), sleep });
          } finally {
            this.refresh = true;
          }
        });
      },

      jump(cx) {
        const target = this.projection?.blockedJump;
        if (!target || live.gesture) return;
        if (target.rect) {
          live.rect = target.rect;
          this.tick(cx);
          return;
        }
        const terminal = host.focused?.()?.terminal;
        if (!terminal || !(target.scrollLines > 0)) return;
        noteOwnMove();
        try {
          host.run?.("terminal.scroll", { lines: target.scrollLines, terminal });
        } catch {
          return;
        }
        live.jumpPending = true;
        this.tick(cx);
        host.after(cx, SESSION_TIMING.wheelFollowMs, (tcx) => this.tick(tcx));
      },

      stepAside(reason, cx) {
        if (this.leaving || this.closed || live.gesture) return;
        this.leaving = true;
        this.pending = null;
        if (this.focusHandle?.is_focused?.()) {
          const terminal = host.focused?.()?.terminal;
          if (terminal) host.run?.("pane.focus", { terminal });
        }
        live.focused = false;
        if (live.keys.peek) live.keys = { ...live.keys, peek: false, xray: live.keys.sticky };
        const go = () => {
          if (this.closed) return;
          const target = this.projection?.window?.at
            ? this.projection
            : (this.props?.at
              ? { window: { at: this.props.at, width: this.props.width, height: this.props.height }, screenRows: this.projection?.screenRows ?? 0 }
              : null);
          openPaused(target, reason);
          if (this.overlayId) host.closeOverlay(this.overlayId);
        };
        if (reason === "wheel") {
          go();
          return;
        }
        host.notify?.(cx);
        host.after(cx, SESSION_TIMING.fadeOutMs, go);
      },

      press(mode, event) {
        if (this.leaving) return;
        this.pending = { mode, x: event?.position?.x ?? 0, y: event?.position?.y ?? 0 };
      },

      pressBody(event) {
        this.press("move", event);
      },

      pressPill(edge, event) {
        this.press(edge, event);
      },

      movePress(event) {
        const step = pressMove(this.pending, event, zoomOf(host.settings?.()));
        if (step === "release") this.pending = null;
        if (step !== "drag") return;
        const { mode, y } = this.pending;
        this.pending = null;
        live.focused = true;
        this.beginGesture(mode, y);
      },

      releasePress(cx) {
        const press = this.pending;
        this.pending = null;
        if (press?.mode === "move") this.stepAside("click", cx);
      },

      beginGesture(mode, startY) {
        const projection = this.projection;
        if (!projection?.main || live.gesture) return;
        const main = projection.main;
        const id = openFrameless(main, {
          role: "gesture",
          mode,
          startY: startY ?? 0,
          rect: { top: projection.frame.y - main.y, height: projection.frame.height },
        });
        live.gesture = id;
        if (this.overlayId) host.closeOverlay(this.overlayId);
      },

      takeKeyboard() {
        if (this.closed || !live.focused) return;
        this.focusHandle?.focus?.();
      },

      watchFocus(cx) {
        if (!this.focusHandle || !live.focused) return;
        if (this.focusHandle.is_focused?.()) {
          this.hadFocus = true;
          return;
        }
        if (!this.hadFocus) return;
        this.hadFocus = false;
        live.focused = false;
        if (live.keys.peek) {
          live.keys = withXray({ ...live.keys, peek: false });
          host.notify?.(cx);
        }
      },

      onKey(type, event, cx, { editing = false } = {}) {
        const target = this.projection?.quiet?.reason === "not-terminal" ? null : host.focused?.()?.terminal ?? null;
        const out = loupeKey(live.keys, { ...event, type }, { target: Boolean(target), editing: Boolean(editing) });
        if (!out.handled) return false;
        const changed = out.state.xray !== live.keys.xray;
        live.keys = out.state;
        if (out.action === "release") {
          live.focused = false;
          this.hadFocus = false;
          if (target) host.run?.("pane.focus", { terminal: target });
        } else if (out.action === "close") {
          closeAll();
          return true;
        }
        if (changed) host.notify?.(cx);
        return true;
      },

      toggleXray(cx) {
        live.keys = toggleXrayState(live.keys);
        host.notify?.(cx);
      },

      close() {
        this.closed = true;
        this.stopPolling();
        runtime.abandonRequests(instance);
        runtime.releaseOpener(this.overlayId);
        if (this.overlayId) live.loupes.delete(this.overlayId);
      },
    };
    return instance;
  }

  function createGesture(initialProps = {}) {
    const instance = {
      overlayId: initialProps?.overlay ?? null,
      closed: false,
      drag: null,
      settling: false,
      rows: null,
      projection: null,
      look: null,

      get mode() {
        return this.drag?.mode ?? "move";
      },

      start(overlayId, props = initialProps) {
        if (overlayId) this.overlayId = overlayId;
        live.gesture = this.overlayId;
        this.drag = { mode: props?.mode ?? "move", startY: Number(props?.startY) || 0, start: props?.rect ?? live.rect };
        this.rows = null;
        const focus = host.focused?.() ?? null;
        const snapshot = gatherSnapshot(this.drag.start, null, { hud: { offered: {} } });
        if (focus?.terminal) {
          this.rows = readRows(focus.terminal, snapshot.scroll, 0);
          snapshot.rows = this.rows;
        }
        this.look = lookOf(snapshot.settings);
        this.projection = project(snapshot);
      },

      dragRect(y) {
        const zoom = zoomOf(host.settings?.());
        const dy = (y - this.drag.startY) / zoom;
        const { top, height } = this.drag.start;
        if (this.drag.mode === "top") return { top: top + dy, height: height - dy };
        if (this.drag.mode === "bottom") return { top, height: height + dy };
        return { top: top + dy, height };
      },

      reproject(rect) {
        const snapshot = gatherSnapshot(rect, this.rows, { hud: { offered: {} } });
        this.projection = project(snapshot);
      },

      follow(event, cx) {
        if (this.settling || !this.drag) return;
        if (!event?.pressed_button) {
          this.release(cx);
          return;
        }
        this.reproject(this.dragRect(event.position?.y ?? this.drag.startY));
        host.notify?.(cx);
      },

      release(cx) {
        if (this.settling || !this.projection) return;
        this.settling = true;
        const settled = this.projection.settled;
        live.rect = settled;
        this.reproject(settled);
        host.notify?.(cx);
        host.after(cx, SESSION_TIMING.settleMs + SESSION_TIMING.settleReopenBufferMs, () => {
          if (this.closed) return;
          live.gesture = null;
          handoffToLoupe(this.overlayId, () => openLoupe(this.projection, false), { closeOpener: true });
        });
      },

      close() {
        this.closed = true;
        runtime.abandonRequests(instance);
        runtime.releaseOpener(this.overlayId);
        if (this.overlayId && live.gesture === this.overlayId) live.gesture = null;
      },
    };
    return instance;
  }

  function createPaused() {
    const instance = {
      overlayId: null,
      poll: null,
      done: false,
      locale: null,

      start(overlayId, cx) {
        if (overlayId) {
          this.overlayId = overlayId;
          live.loupes.add(overlayId);
        }
        this.startPolling(cx);
      },

      startPolling(cx) {
        if (this.poll || this.done || host.windowVisible?.() === false) return;
        this.poll = host.every(cx, SESSION_TIMING.pollMs, (timerCx) => this.check(timerCx));
      },

      stopPolling() {
        this.poll?.cancel?.();
        this.poll = null;
      },

      check(cx) {
        if (this.done) return;
        if (host.windowVisible?.() === false) {
          this.stopPolling();
          return;
        }
        const nextLocale = host.sharedLocale?.() ?? "en";
        if (this.locale !== null && nextLocale !== this.locale) {
          this.locale = nextLocale;
          host.notify?.(cx);
        }
        const focus = host.focused?.() ?? null;
        const terminal = focus?.terminal ?? null;
        const pane = findFocusedPane(focus, host.panes?.());
        const step = settle(
          live.yieldMachine,
          readYieldView(terminal, pane?.scroll ?? null, live.yieldScreenRows, true),
          nowOf(),
        );
        live.yieldMachine = step.state;
        if (step.back) this.resume();
      },

      pointer(position) {
        if (insideYieldRect(position)) live.yieldMachine = pointerActivity(live.yieldMachine, nowOf());
      },

      resume() {
        if (this.done) return;
        this.done = true;
        this.stopPolling();
        live.yieldMachine = shown();
        handoffToLoupe(this.overlayId, () => openFresh(true), { closeOpener: true });
      },

      cancel() {
        this.done = true;
        this.stopPolling();
        closeAll();
      },

      noteLocale(locale) {
        this.locale = locale;
      },

      close() {
        this.done = true;
        this.stopPolling();
        runtime.releaseOpener(this.overlayId);
        if (this.overlayId) live.loupes.delete(this.overlayId);
      },
    };
    return instance;
  }

  return {
    state: () => ({
      open: isLoupeOpen(),
      focused: live.focused,
      xray: live.keys.xray,
      stickyXray: live.keys.sticky,
      peeking: live.keys.peek,
      yielded: live.yieldMachine.mode === "yielded",
      gestureActive: Boolean(live.gesture),
      rect: live.rect ? { ...live.rect } : null,
      markerOpen: Boolean(live.marker),
      settingsOpen: Boolean(live.settings),
    }),
    xray: () => live.keys.xray,
    openSettings,
    startSettings,
    closeSettings,
    startMarker,
    runLauncher,
    closeLauncher,
    createLoupe,
    createGesture,
    createPaused,
    closeAll,
  };
}
