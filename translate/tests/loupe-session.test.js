import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ARBOR_SETTINGS_OVERLAY_MODE,
  DRAG_SLOP,
  SESSION_TIMING,
  YIELD_TIMING,
  createLoupeSession,
  resolveSurface,
} from "../mods/translate/core/loupe-session.js";
import { arborLayout, rowsOf } from "./fixtures.js";
import { DEFAULT_SETTINGS } from "../mods/translate/core/settings.js";
import { createTranslationRuntime } from "../mods/translate/core/translation-runtime.js";

function makeFocusHandle(initialFocused = false) {
  return {
    focused: initialFocused,
    focusCalls: 0,
    focus() {
      this.focused = true;
      this.focusCalls += 1;
    },
    is_focused() {
      return this.focused;
    },
  };
}

/**
 * Deterministic fake Herdr host rig mirroring the real Herdr/GPUI APIs used by the production
 * `loupe-session.js` adapter (viewport_size, layout, panes, terminalRows, openOverlay,
 * closeOverlay, run, hc, cx.timer.after/every, cx.spawn, cx.notify).
 */
function makeHostRig({
  lines = ["Hello world from the coding agent."],
  scroll = undefined,
  settings = {},
  viewport = { width: 1508, height: 820 },
  layout = arborLayout(),
  layoutOptions = { pane_gaps: "8" },
  agentStatus = null,
  windowVisible = true,
  sharedLocale = "en",
  runtime = null,
  runtimeSettings = {},
} = {}) {
  let nowMs = 10_000;
  let nextOverlaySeq = 0;
  let nextTimerSeq = 0;
  const overlays = new Map();
  const opened = [];
  const closed = [];
  const runs = [];
  const hcCalls = [];
  const timers = new Map();
  const spawned = [];
  const composerCalls = { synced: [], closed: 0 };
  const cardCalls = { closed: 0 };
  const notifications = [];

  let currentLines = lines.slice();
  let currentScroll = scroll !== undefined ? scroll : { total: currentLines.length, offset: 0, len: 36, from_bottom: 0 };
  let currentFocus = { space: "s1", tab: "tab1", pane: "p1", terminal: "t1" };
  let currentPanes = [{ pane: "p1", terminal: "t1", tab: "tab1", title: "claude", name: null, focused: true, status: agentStatus, scroll: currentScroll }];
  let currentSettings = { zoom: 1, font_size: 14, terminal_line_height: 1, terminal_padding: [14, 12], ...settings };
  let currentViewport = viewport;
  let currentVisible = windowVisible;
  let currentLocale = sharedLocale;
  let readRowsCount = 0;

  const heldOpeners = [];
  const releasedOpeners = [];
  const dispatched = [];
  const abandoned = [];
  const shownHistory = [];
  let loaded = true;
  let loadedResolve = null;
  let loadedPromise = Promise.resolve();
  let currentRuntimeSettings = {
    ...DEFAULT_SETTINGS,
    ...runtimeSettings,
  };

  const defaultRuntime = {
    ensureLoaded() {},
    whenLoaded() {
      return loadedPromise;
    },
    currentSettings() {
      return currentRuntimeSettings;
    },
    activeLayoutName() {
      return "main";
    },
    translationView() {
      return {
        loaded,
        hasCredentials: true,
        provider: "v2",
        error: null,
        translations: {},
        languages: currentRuntimeSettings.languages,
        protectedTerms: currentRuntimeSettings.protectedTerms,
        unfolded: new Set(),
        manualOnly: currentRuntimeSettings.manualOnly,
        usage: { billed: 0, softCap: currentRuntimeSettings.softCap, overCap: false },
      };
    },
    isSending: () => false,
    dispatch(work, _cx, owner) {
      dispatched.push({ work, owner, at: nowMs });
    },
    holdOpener(id) {
      if (id != null) heldOpeners.push(id);
    },
    releaseOpener(id) {
      if (id != null) releasedOpeners.push(id);
    },
    abandonRequests(owner) {
      abandoned.push(owner);
    },
    markShown(keys) {
      shownHistory.push(keys);
    },
    maybeSaveCache() {},
  };

  const cx = {
    notify() {
      notifications.push(nowMs);
    },
  };

  function scheduleTimer(kind, delayMs, fn) {
    const id = ++nextTimerSeq;
    const entry = {
      id,
      kind,
      interval: delayMs,
      at: nowMs + Math.max(0, delayMs),
      fn,
      cancelled: false,
    };
    timers.set(id, entry);
    return {
      cancel() {
        entry.cancelled = true;
        timers.delete(id);
      },
    };
  }

  function advance(ms) {
    const target = nowMs + ms;
    for (;;) {
      let next = null;
      for (const entry of timers.values()) {
        if (entry.cancelled || entry.at > target) continue;
        if (!next || entry.at < next.at || (entry.at === next.at && entry.id < next.id)) next = entry;
      }
      if (!next) break;
      nowMs = next.at;
      if (next.kind === "after") {
        timers.delete(next.id);
      } else {
        next.at = nowMs + next.interval;
      }
      next.fn(cx);
    }
    nowMs = target;
  }

  const host = {
    mod: "translate",
    now: () => nowMs,
    settings: () => currentSettings,
    viewport: () => currentViewport,
    layout: () => layout,
    layoutOptions: () => layoutOptions,
    focused: () => currentFocus,
    panes: () => currentPanes,
    windowVisible: () => currentVisible,
    sharedLocale: () => currentLocale,
    setupSignature: () => [false, false, null],
    composerOpen: () => false,
    syncComposer: (proj) => composerCalls.synced.push(proj),
    closeComposer: () => {
      composerCalls.closed += 1;
    },
    closeCard: () => {
      cardCalls.closed += 1;
    },
    terminalRows(terminal, from, count) {
      readRowsCount += 1;
      if (!terminal || terminal !== currentFocus?.terminal) return null;
      const all = rowsOf(currentLines);
      const start = Math.max(0, from);
      const slice = all.slice(start, start + Math.max(0, count));
      return { total: all.length, rows: slice };
    },
    openOverlay(spec) {
      const id = `ov-${++nextOverlaySeq}`;
      const record = { id, ...spec, props: { ...(spec.props ?? {}), overlay: id } };
      overlays.set(id, record);
      opened.push(record);
      return id;
    },
    closeOverlay(id) {
      if (!id) return;
      closed.push(id);
      overlays.delete(id);
    },
    run(command, args) {
      runs.push({ command, args, at: nowMs });
    },
    hc(args) {
      hcCalls.push({ args, at: nowMs });
      return Promise.resolve();
    },
    after(_cx, ms, fn) {
      return scheduleTimer("after", ms, fn);
    },
    every(_cx, ms, fn) {
      return scheduleTimer("every", ms, fn);
    },
    spawn(_cx, task) {
      const p = Promise.resolve().then(() => task({ sleep: () => Promise.resolve() }));
      spawned.push(p);
      return p;
    },
    notify(ncx) {
      (ncx ?? cx).notify();
    },
    runtime: runtime ?? defaultRuntime,
  };

  const session = createLoupeSession(host);

  return {
    session,
    host,
    cx,
    overlays,
    opened,
    closed,
    runs,
    hcCalls,
    spawned,
    composerCalls,
    cardCalls,
    notifications,
    heldOpeners,
    releasedOpeners,
    dispatched,
    abandoned,
    shownHistory,
    timers,
    advance,
    now: () => nowMs,
    setNow: (ms) => { nowMs = ms; },
    readRowsCount: () => readRowsCount,
    setLines: (next, nextScroll) => {
      currentLines = next.slice();
      if (nextScroll !== undefined) currentScroll = nextScroll;
      else if (currentScroll) currentScroll = { ...currentScroll, total: currentLines.length };
      currentPanes = currentPanes.map((p) => (p.terminal === currentFocus?.terminal ? { ...p, scroll: currentScroll } : p));
    },
    setFocus: (focus, panes) => {
      currentFocus = focus;
      if (panes) currentPanes = panes;
    },
    setSettings: (patch) => {
      currentSettings = { ...currentSettings, ...patch };
    },
    setViewport: (vp) => {
      currentViewport = vp;
    },
    setWindowVisible: (v) => {
      currentVisible = v;
    },
    setLocale: (loc) => {
      currentLocale = loc;
    },
    setRuntimeSettings: (patch) => {
      currentRuntimeSettings = { ...currentRuntimeSettings, ...patch };
    },
    setLoadedPending: () => {
      loaded = false;
      loadedPromise = new Promise((res) => { loadedResolve = res; });
    },
    finishLoading: () => {
      loaded = true;
      loadedResolve?.();
    },
  };
}

describe("Loupe Session: surface resolution and Arbor Settings tab declaration", () => {
  it("resolves embedded Arbor Settings tab, default launcher, and explicit roles", () => {
    assert.deepEqual(
      resolveSurface({ embedded: true, overlayMode: ARBOR_SETTINGS_OVERLAY_MODE, overlay: "ov-1" }),
      { role: "settings", embedded: true },
    );
    assert.deepEqual(resolveSurface({ overlayMode: ARBOR_SETTINGS_OVERLAY_MODE }), { role: "settings", embedded: true });
    assert.deepEqual(resolveSurface({ overlay: "mod-translate" }), { role: "launcher", embedded: false });
    assert.deepEqual(resolveSurface(null), { role: "launcher", embedded: false });
    assert.deepEqual(resolveSurface({ role: "loupe" }), { role: "loupe", embedded: false });
    assert.deepEqual(resolveSurface({ role: "paused" }), { role: "paused", embedded: false });
  });

  it("declares the Translate tab in mod.json for every Arbor UI locale", () => {
    const manifest = JSON.parse(readFileSync(new URL("../mods/translate/mod.json", import.meta.url), "utf8"));
    const ARBOR_LOCALES = ["de", "es", "fr", "ja", "ko", "zh-CN", "zh-TW"];
    assert.equal(manifest.arborSettings.id, "translate");
    assert.equal(manifest.arborSettings.title, "Translate");
    assert.equal(typeof manifest.arborSettings.order, "number");
    assert.deepEqual(Object.keys(manifest.arborSettings.titles).sort(), ARBOR_LOCALES);
    for (const code of ARBOR_LOCALES) assert.ok(manifest.arborSettings.titles[code].trim(), code);
  });
});

describe("Loupe Session: launcher toggle, opener handoff, and clean teardown", () => {
  it("opens the Loupe with an automatic opener hold, closes the launcher on next tick, and releases on close", () => {
    const rig = makeHostRig();
    rig.session.runLauncher("launcher-1", rig.cx);

    assert.deepEqual(rig.heldOpeners, ["launcher-1"]);
    const loupeOpen = rig.opened.find((o) => o.props.role === "loupe");
    assert.ok(loupeOpen, "launcher should open a loupe overlay");
    assert.equal(rig.closed.includes("launcher-1"), false, "launcher closes on after(0), not synchronously");

    rig.advance(0);
    assert.ok(rig.closed.includes("launcher-1"));

    rig.session.closeLauncher("launcher-1");
    assert.deepEqual(rig.releasedOpeners, ["launcher-1"]);
  });

  it("tears down Loupe, Paused Pill, restart marker, Composer, and Card on toggle-off", () => {
    const rig = makeHostRig({ runtimeSettings: { reopenOnRestart: true } });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    rig.session.closeLauncher("launcher-1");

    const loupeSpec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe = rig.session.createLoupe(loupeSpec.props);
    loupe.start(loupeSpec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });

    const markerSpec = rig.opened.find((o) => o.props.role === "marker");
    assert.ok(markerSpec, "restoreOnStart should open restart marker");
    assert.equal(rig.session.state().open, true);
    assert.equal(rig.session.state().markerOpen, true);

    // Toggle off via a second launcher invocation.
    rig.session.runLauncher("launcher-2", rig.cx);
    assert.ok(rig.closed.includes(loupeSpec.id));
    assert.ok(rig.closed.includes(markerSpec.id));
    assert.equal(rig.composerCalls.closed, 1);
    assert.equal(rig.cardCalls.closed, 1);
    assert.equal(rig.session.state().open, false);
    assert.equal(rig.session.state().markerOpen, false);

    // Closing the Loupe stops its polling timer and abandons in-flight requests.
    loupe.close();
    assert.equal(rig.abandoned.length, 1);
    rig.advance(0);
    assert.ok(rig.closed.includes("launcher-2"));
    assert.equal(rig.timers.size, 0, "no leaked polling or delayed timers after close");
  });
});

describe("Loupe Session: tick orchestration, row-read throttling, resettle, marker, and visibility", () => {
  it("throttles normal-screen row reads to 500ms unless refreshed, and reads alternate screen every poll", () => {
    const rig = makeHostRig();
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupeSpec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe = rig.session.createLoupe(loupeSpec.props);
    loupe.start(loupeSpec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    // First poll populates screenRows; once settled, unchanged history throttles for 500ms.
    rig.advance(SESSION_TIMING.pollMs);
    const baseline = rig.readRowsCount();

    // 4 polls (400ms): scroll window unchanged, so no extra terminalRows calls.
    rig.advance(400);
    assert.equal(rig.readRowsCount(), baseline);

    // At 500ms, TEXT_REFRESH_MS triggers a fresh read for in-place output.
    rig.advance(100);
    assert.equal(rig.readRowsCount(), baseline + 1);

    // Explicit Refresh reads immediately even within the 500ms window.
    loupe.requestRefresh(rig.cx);
    assert.equal(rig.readRowsCount(), baseline + 2);

    // Alternate screen (scroll === null) reads rows on every poll.
    rig.setLines(["Screen line 1", "Screen line 2"], null);
    const beforeAlt = rig.readRowsCount();
    rig.advance(SESSION_TIMING.pollMs);
    const afterFirstAlt = rig.readRowsCount();
    assert.ok(afterFirstAlt > beforeAlt);
    rig.advance(SESSION_TIMING.pollMs);
    assert.ok(rig.readRowsCount() > afterFirstAlt);
    loupe.close();
  });

  it("re-settles and reopens the Loupe with automatic opener hold when font size changes row geometry", () => {
    const rig = makeHostRig({ lines: ["First paragraph of output."] });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupe1Spec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe1 = rig.session.createLoupe(loupe1Spec.props);
    loupe1.start(loupe1Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    const initialRect = rig.session.state().rect;

    // Change font size from 14 to 17 (29 rows fit in 674px inner height).
    rig.setSettings({ font_size: 17 });
    rig.setLines(["First paragraph of output."], { total: 1, offset: 0, len: 29, from_bottom: 0 });
    rig.advance(SESSION_TIMING.pollMs);

    const loupe2Spec = rig.opened.filter((o) => o.props.role === "loupe")[1];
    assert.ok(loupe2Spec, "geometry shift should reopen the Loupe at the resettled rect");
    assert.ok(rig.heldOpeners.includes(loupe1Spec.id), "reopen must hold opener automatically");
    assert.ok(rig.closed.includes(loupe1Spec.id), "reopen must close the replaced Loupe");
    assert.notDeepEqual(rig.session.state().rect, initialRect);

    loupe1.close();
    assert.ok(rig.releasedOpeners.includes(loupe1Spec.id));
  });

  it("reopens Loupe cleanly from restart marker after settle + hydration without racing opener holds", async () => {
    const rig = makeHostRig({ runtimeSettings: { reopenOnRestart: true } });
    rig.setLoadedPending();

    const marker = rig.session.startMarker("marker-1", rig.cx);
    assert.equal(rig.session.state().markerOpen, true);

    // Marker settles at 400ms, still waiting for runtime hydration.
    rig.advance(SESSION_TIMING.markerSettleMs);
    await Promise.resolve();
    assert.equal(rig.opened.length, 0);

    // Hydration completes: reopens Loupe and keeps marker (no holdOpener since marker stays open).
    rig.finishLoading();
    await new Promise((r) => setImmediate(r));
    assert.equal(rig.opened.filter((o) => o.props.role === "loupe").length, 1);
    assert.equal(rig.closed.includes("marker-1"), false);
    assert.equal(rig.heldOpeners.includes("marker-1"), false);
    marker.close();
    assert.equal(rig.session.state().markerOpen, false);

    // When reopenOnRestart is off, marker closes itself cleanly without opening a Loupe.
    const rigOff = makeHostRig({ runtimeSettings: { reopenOnRestart: false } });
    const markerOff = rigOff.session.startMarker("marker-2", rigOff.cx);
    rigOff.advance(SESSION_TIMING.markerSettleMs);
    await new Promise((r) => setImmediate(r));
    assert.equal(rigOff.opened.length, 0);
    assert.ok(rigOff.closed.includes("marker-2"));
    assert.equal(rigOff.session.state().markerOpen, false);
    markerOff.close();
  });

  it("tracks standalone Settings dialog separately from embedded Arbor Settings tab", () => {
    const rig = makeHostRig();
    rig.session.startSettings("arbor-tab-1", { embedded: true });
    assert.equal(rig.session.state().settingsOpen, false);

    rig.session.openSettings();
    const dlg = rig.opened.find((o) => o.props.role === "settings");
    assert.ok(dlg);
    assert.equal(rig.session.state().settingsOpen, true);

    // Calling openSettings while already open is a no-op.
    rig.session.openSettings();
    assert.equal(rig.opened.filter((o) => o.props.role === "settings").length, 1);

    rig.session.closeSettings(dlg.id);
    assert.equal(rig.session.state().settingsOpen, false);
  });

  it("pauses polling while the Herdr window is hidden and resumes when shown", () => {
    const rig = makeHostRig();
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupeSpec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe = rig.session.createLoupe(loupeSpec.props);
    loupe.start(loupeSpec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    assert.equal(rig.timers.size, 1);

    rig.setWindowVisible(false);
    rig.advance(SESSION_TIMING.pollMs);
    assert.equal(rig.timers.size, 0, "poll timer cancels while window is hidden");

    rig.setWindowVisible(true);
    loupe.startPolling(rig.cx);
    assert.equal(rig.timers.size, 1, "poll timer restarts when visible again");
    loupe.close();
  });
});

describe("Loupe Session: body click to Yield, Paused Pill settle, resume, and cancel", () => {
  it("yields on a body click (including jitter within DRAG_SLOP), holds while pointer works inside rect, and reopens re-projected with opener hold/release", () => {
    const rig = makeHostRig({ lines: ["Line one of prose.", "Line two of prose."] });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    rig.session.closeLauncher("launcher-1");

    const loupe1Spec = rig.opened.find((o) => o.props.role === "loupe");
    const focusHandle = makeFocusHandle(true);
    const loupe1 = rig.session.createLoupe(loupe1Spec.props);
    loupe1.start(loupe1Spec.id, { focusHandle, cx: rig.cx });

    // Press body, jitter within DRAG_SLOP (< 4px), then release: treated as click -> Yield.
    loupe1.pressBody({ position: { x: 400, y: 500 } });
    loupe1.movePress({ position: { x: 400 + DRAG_SLOP - 1, y: 500 }, pressed_button: "left" });
    loupe1.releasePress(rig.cx);

    assert.equal(loupe1.leaving, true);
    assert.ok(rig.runs.some((r) => r.command === "pane.focus" && r.args.terminal === "t1"), "hands keyboard back to Target Terminal");
    // Still fading out before fadeOutMs.
    rig.advance(SESSION_TIMING.fadeOutMs - 10);
    assert.equal(rig.opened.some((o) => o.props.role === "paused"), false);

    // At fadeOutMs, Paused Pill opens at top-right of the yielded Loupe rect and Loupe closes.
    rig.advance(10);
    const pillSpec = rig.opened.find((o) => o.props.role === "paused");
    assert.ok(pillSpec, "Paused Pill opens after fade-out");
    assert.ok(rig.closed.includes(loupe1Spec.id));
    assert.equal(rig.session.state().yielded, true);
    loupe1.close();

    // Start Paused Pill adapter.
    const paused = rig.session.createPaused();
    paused.start(pillSpec.id, rig.cx);
    assert.equal(rig.session.state().open, true, "Paused Pill counts as open Loupe");

    // Pointer moving inside the yielded Loupe rect extends the Yield past pointerIdleMs.
    const inside = { x: loupe1Spec.at.x + 20, y: loupe1Spec.at.y + 20 };
    rig.advance(400);
    paused.pointer(inside);
    rig.advance(YIELD_TIMING.pointerIdleMs - 100);
    assert.equal(rig.opened.filter((o) => o.props.role === "loupe").length, 1, "still yielded while pointer idle window has not elapsed");

    // Pointer moving outside the old rect does not extend the Yield.
    paused.pointer({ x: 1, y: 1 });
    rig.advance(100);

    // Settled: reopens Loupe with fadeIn, holds Paused Pill as opener, closes Paused Pill.
    const loupe2Spec = rig.opened.filter((o) => o.props.role === "loupe")[1];
    assert.ok(loupe2Spec, "Loupe reopens once pointer and screen settle");
    assert.equal(loupe2Spec.props.fadeIn, true);
    assert.ok(rig.heldOpeners.includes(pillSpec.id), "unpause automatically holds Paused Pill opener");
    assert.ok(rig.closed.includes(pillSpec.id));

    paused.close();
    assert.ok(rig.releasedOpeners.includes(pillSpec.id));
    assert.equal(rig.session.state().yielded, false);

    // New Loupe clears fadeIn after fadeInDelayMs.
    const loupe2 = rig.session.createLoupe(loupe2Spec.props);
    assert.equal(loupe2.fadeIn, true);
    loupe2.start(loupe2Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    rig.advance(SESSION_TIMING.fadeInDelayMs);
    assert.equal(loupe2.fadeIn, false);
    loupe2.close();
  });

  it("ignores a pill press released without dragging, and supports Paused Pill click resume, locale switch, and cancel", () => {
    const rig = makeHostRig({ runtimeSettings: { reopenOnRestart: true } });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupe1Spec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe1 = rig.session.createLoupe(loupe1Spec.props);
    loupe1.start(loupe1Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });

    // Resize pill click does NOT yield.
    loupe1.pressPill("top", { position: { x: 400, y: 500 } });
    loupe1.releasePress(rig.cx);
    assert.equal(loupe1.leaving, false);

    // Body click yields -> Paused Pill.
    loupe1.pressBody({ position: { x: 400, y: 500 } });
    loupe1.releasePress(rig.cx);
    rig.advance(SESSION_TIMING.fadeOutMs);
    loupe1.close();

    const pill1 = rig.opened.find((o) => o.props.role === "paused");
    const paused1 = rig.session.createPaused();
    paused1.start(pill1.id, rig.cx);
    paused1.noteLocale("en");

    // Switching Arbor locale while paused notifies the pill to redraw.
    const beforeNotify = rig.notifications.length;
    rig.setLocale("ja");
    rig.advance(SESSION_TIMING.pollMs);
    assert.ok(rig.notifications.length > beforeNotify);

    // Clicking the Paused chip resumes immediately with opener hold.
    paused1.resume();
    assert.ok(rig.heldOpeners.includes(pill1.id));
    assert.ok(rig.closed.includes(pill1.id));
    paused1.close();

    // Yield a second time, then click ✕ on Paused Pill: tears down pill AND restart marker.
    const loupe2Spec = rig.opened.filter((o) => o.props.role === "loupe")[1];
    const loupe2 = rig.session.createLoupe(loupe2Spec.props);
    loupe2.start(loupe2Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    loupe2.pressBody({ position: { x: 400, y: 500 } });
    loupe2.releasePress(rig.cx);
    rig.advance(SESSION_TIMING.fadeOutMs);
    loupe2.close();

    const pill2 = rig.opened.filter((o) => o.props.role === "paused")[1];
    const paused2 = rig.session.createPaused();
    paused2.start(pill2.id, rig.cx);
    const markerSpec = rig.opened.find((o) => o.props.role === "marker");
    assert.ok(markerSpec);

    paused2.cancel();
    assert.ok(rig.closed.includes(pill2.id));
    assert.ok(rig.closed.includes(markerSpec.id));
    assert.equal(rig.session.state().open, false);
    assert.equal(rig.session.state().markerOpen, false);
    assert.equal(rig.session.state().yielded, false);
    paused2.close();
  });
});

describe("Loupe Session: drag/resize gesture snapping and X-Ray Peek focus/blur cleanup", () => {
  it("scales DRAG_SLOP by zoom, enters gesture mode, snaps on release, and reopens focused with opener hold", () => {
    const rig = makeHostRig({ settings: { zoom: 2 }, viewport: { width: 3016, height: 1640 } });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupe1Spec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe1 = rig.session.createLoupe(loupe1Spec.props);
    loupe1.start(loupe1Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    const startRect = rig.session.state().rect;

    // At zoom 2, moving 6 window px is only 3 Loupe px (< DRAG_SLOP=4), so no gesture yet.
    loupe1.pressBody({ position: { x: 400, y: 500 } });
    loupe1.movePress({ position: { x: 400, y: 500 - DRAG_SLOP * 1.5 }, pressed_button: "left" });
    assert.equal(rig.session.state().gestureActive, false);

    // Moving 8 window px = 4 Loupe px crosses DRAG_SLOP -> enters gesture mode and sets focused.
    loupe1.movePress({ position: { x: 400, y: 500 - DRAG_SLOP * 2 }, pressed_button: "left" });
    assert.equal(rig.session.state().gestureActive, true);
    assert.equal(rig.session.state().focused, true);
    assert.ok(rig.closed.includes(loupe1Spec.id));
    loupe1.close();

    const gestureSpec = rig.opened.find((o) => o.props.role === "gesture");
    assert.ok(gestureSpec);
    const gesture = rig.session.createGesture(gestureSpec.props);
    gesture.start(gestureSpec.id, gestureSpec.props);

    // Drag up by 80 window px (= 40 logical px at zoom 2), then release via pressed_button: null.
    gesture.follow({ position: { x: 400, y: 420 }, pressed_button: "left" }, rig.cx);
    assert.ok(gesture.projection.frame.y < loupe1Spec.at.y / 2, "gesture preview moved upward");

    gesture.follow({ position: { x: 400, y: 420 }, pressed_button: null }, rig.cx);
    assert.equal(gesture.settling, true);
    const snappedRect = rig.session.state().rect;
    assert.ok(snappedRect.top < startRect.top, "rect updated to snapped upward position");

    // Wait settleMs + settleReopenBufferMs -> holds gesture opener, reopens Loupe, closes gesture.
    rig.advance(SESSION_TIMING.settleMs + SESSION_TIMING.settleReopenBufferMs);
    assert.ok(rig.heldOpeners.includes(gestureSpec.id));
    assert.ok(rig.closed.includes(gestureSpec.id));
    assert.equal(rig.session.state().gestureActive, false);
    gesture.close();
    assert.ok(rig.releasedOpeners.includes(gestureSpec.id));

    // Reopened Loupe takes keyboard focus after 1 tick.
    const loupe2Spec = rig.opened.filter((o) => o.props.role === "loupe")[1];
    assert.ok(loupe2Spec);
    const focus2 = makeFocusHandle(false);
    const loupe2 = rig.session.createLoupe(loupe2Spec.props);
    loupe2.start(loupe2Spec.id, { focusHandle: focus2, cx: rig.cx });
    assert.equal(focus2.focusCalls, 0);
    rig.advance(0);
    assert.equal(focus2.focusCalls, 1);
    assert.equal(focus2.is_focused(), true);
    loupe2.close();
  });

  it("resizes from top and bottom pills during gesture mode", () => {
    const rig = makeHostRig();
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupe1Spec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe1 = rig.session.createLoupe(loupe1Spec.props);
    loupe1.start(loupe1Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    const startRect = rig.session.state().rect;

    loupe1.pressPill("top", { position: { x: 400, y: 400 } });
    loupe1.movePress({ position: { x: 400, y: 390 }, pressed_button: "left" });
    loupe1.close();

    const gestureSpec = rig.opened.find((o) => o.props.role === "gesture");
    const gesture = rig.session.createGesture(gestureSpec.props);
    gesture.start(gestureSpec.id, gestureSpec.props);
    gesture.follow({ position: { x: 400, y: 340 }, pressed_button: "left" }, rig.cx);
    gesture.release(rig.cx);
    assert.ok(rig.session.state().rect.height > startRect.height, "dragging top pill up grows height");
    rig.advance(SESSION_TIMING.settleMs + SESSION_TIMING.settleReopenBufferMs);
    gesture.close();
  });

  it("clears temporary Space X-Ray Peek on focus loss while preserving sticky X-Ray, and handles Esc and editing guard", () => {
    const rig = makeHostRig();
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupe1Spec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe1 = rig.session.createLoupe(loupe1Spec.props);
    const focus1 = makeFocusHandle(false);
    loupe1.start(loupe1Spec.id, { focusHandle: focus1, cx: rig.cx });

    // Drag once to give the session keyboard focus, then reopen Loupe.
    loupe1.pressBody({ position: { x: 400, y: 500 } });
    loupe1.movePress({ position: { x: 400, y: 480 }, pressed_button: "left" });
    loupe1.close();
    const gSpec = rig.opened.find((o) => o.props.role === "gesture");
    const gesture = rig.session.createGesture(gSpec.props);
    gesture.start(gSpec.id, gSpec.props);
    gesture.release(rig.cx);
    rig.advance(SESSION_TIMING.settleMs + SESSION_TIMING.settleReopenBufferMs);
    gesture.close();

    const loupe2Spec = rig.opened.filter((o) => o.props.role === "loupe")[1];
    const focus2 = makeFocusHandle(false);
    const loupe2 = rig.session.createLoupe(loupe2Spec.props);
    loupe2.start(loupe2Spec.id, { focusHandle: focus2, cx: rig.cx });
    rig.advance(0);
    assert.equal(focus2.is_focused(), true);
    // One poll sees hadFocus = true.
    rig.advance(SESSION_TIMING.pollMs);

    // While Setup card input is editing, Space and Esc are left alone.
    assert.equal(loupe2.onKey("down", { key: "space", keystroke: "space" }, rig.cx, { editing: true }), false);
    assert.equal(loupe2.onKey("down", { key: "escape", keystroke: "escape" }, rig.cx, { editing: true }), false);
    assert.equal(rig.session.xray(), false);

    // Unrelated keys and modified Space are left alone.
    assert.equal(loupe2.onKey("down", { key: "a", keystroke: "a" }, rig.cx), false);
    assert.equal(loupe2.onKey("down", { key: "space", keystroke: "cmd-space" }, rig.cx), false);

    // Hold Space -> temporary X-Ray Peek turns on.
    assert.equal(loupe2.onKey("down", { key: "space", keystroke: "space" }, rig.cx), true);
    assert.equal(rig.session.xray(), true);
    assert.equal(rig.session.state().peeking, true);

    // Simulate clicking outside onto the terminal (focus loss before Space key-up).
    focus2.focused = false;
    const beforeBlurNotify = rig.notifications.length;
    rig.advance(SESSION_TIMING.pollMs);
    assert.equal(rig.session.state().focused, false);
    assert.equal(rig.session.state().peeking, false);
    assert.equal(rig.session.xray(), false, "focus loss clears temporary X-Ray Peek");
    assert.ok(rig.notifications.length > beforeBlurNotify);

    // Enable sticky HUD X-Ray, hold Space again, then lose focus -> sticky X-Ray stays on!
    loupe2.toggleXray(rig.cx);
    assert.equal(rig.session.xray(), true);
    assert.equal(rig.session.state().stickyXray, true);

    // Re-focus via Esc test: hold Space and press Esc -> hands focus to Target Terminal, clears peek, preserves sticky.
    loupe2.onKey("down", { key: "space", keystroke: "space" }, rig.cx);
    assert.equal(rig.session.state().peeking, true);
    assert.equal(loupe2.onKey("down", { key: "escape", keystroke: "escape" }, rig.cx), true);
    assert.equal(rig.session.state().peeking, false);
    assert.equal(rig.session.xray(), true, "sticky X-Ray survives Esc and peek end");
    assert.ok(rig.runs.some((r) => r.command === "pane.focus" && r.args.terminal === "t1"));

    // Toggling HUD X-Ray off turns X-Ray off cleanly.
    loupe2.toggleXray(rig.cx);
    assert.equal(rig.session.xray(), false);

    // With no Target Terminal, Esc closes the Loupe completely.
    rig.setFocus(null, []);
    rig.advance(SESSION_TIMING.pollMs);
    assert.equal(loupe2.onKey("down", { key: "escape", keystroke: "escape" }, rig.cx), true);
    assert.ok(rig.closed.includes(loupe2Spec.id));
    assert.equal(rig.session.state().open, false);
    loupe2.close();
  });
});

describe("Loupe Session: scroll sync, wheel carry, Jump own-move, alt-screen scroll-back vs streaming, and choice", () => {
  it("carries fractional wheel deltas, sends terminal.scroll scaled by speed, and yields immediately on whole-line scroll", () => {
    const rig = makeHostRig({
      lines: ["Line 1", "Line 2", "Line 3"],
      settings: { terminal_scroll_speed: 2 },
    });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupeSpec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe = rig.session.createLoupe(loupeSpec.props);
    loupe.start(loupeSpec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });

    // Row height is 18.5px; at speed 2, -4px moves +0.432 lines (< 1 line) -> carried, no scroll or yield.
    loupe.wheel({ delta: { x: 0, y: -4 } }, rig.cx);
    assert.equal(rig.runs.length, 0);
    assert.equal(loupe.leaving, false);

    // Second small pixel delta crosses 1 line -> scrolls +1 line and yields IMMEDIATELY (no fadeOutMs wait).
    loupe.wheel({ delta: { x: 0, y: -6 } }, rig.cx);
    assert.deepEqual(rig.runs[0]?.command, "terminal.scroll");
    assert.deepEqual(rig.runs[0]?.args, { lines: 1, terminal: "t1" });
    assert.equal(rig.opened.some((o) => o.props.role === "paused"), true, "wheel yields immediately");
    assert.ok(rig.closed.includes(loupeSpec.id));
    loupe.close();
  });

  it("maps device wheel lines (3 rows per notch * speed) and pages alternate screen up to 3 page keys", () => {
    const rig = makeHostRig({
      lines: Array.from({ length: 40 }, (_, i) => `Alt row ${i + 1}`),
      scroll: null,
      settings: { terminal_scroll_speed: 1 },
    });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupeSpec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe = rig.session.createLoupe(loupeSpec.props);
    loupe.start(loupeSpec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    rig.advance(SESSION_TIMING.pollMs);
    assert.equal(loupe.projection.quiet, null);
    assert.equal(loupe.projection.hud.altScreen, true);

    // 40 screen rows -> step = 20 rows per Page key.
    // 3 device lines = -9 lines (< 20): carried, no pageup yet, no yield.
    loupe.wheel({ delta: { x: 0, y: 99 }, delta_lines: { x: 0, y: 3 } }, rig.cx);
    assert.equal(rig.runs.length, 0);
    assert.equal(loupe.leaving, false);

    // 5 more device lines = -15 lines -> total -24 -> 1 pageup key, yields immediately.
    loupe.wheel({ delta: { x: 0, y: 99 }, delta_lines: { x: 0, y: 5 } }, rig.cx);
    const pageRuns = rig.runs.filter((r) => r.command === "terminal.send_key");
    assert.equal(pageRuns.length, 1);
    assert.deepEqual(pageRuns[0].args, { keys: "pageup", terminal: "t1" });
    assert.equal(rig.opened.some((o) => o.props.role === "paused"), true);
    loupe.close();

    // Huge wheel fling on alternate screen caps at 3 page keys.
    const rig2 = makeHostRig({
      lines: Array.from({ length: 40 }, (_, i) => `Alt row ${i + 1}`),
      scroll: null,
    });
    rig2.session.runLauncher("launcher-1", rig2.cx);
    rig2.advance(0);
    const l2Spec = rig2.opened.find((o) => o.props.role === "loupe");
    const l2 = rig2.session.createLoupe(l2Spec.props);
    l2.start(l2Spec.id, { focusHandle: makeFocusHandle(), cx: rig2.cx });
    rig2.advance(SESSION_TIMING.pollMs);
    l2.wheel({ delta: { x: 0, y: 99 }, delta_lines: { x: 0, y: 100 } }, rig2.cx);
    assert.equal(rig2.runs.filter((r) => r.command === "terminal.send_key" && r.args.keys === "pageup").length, 3);
    l2.close();
  });

  it("yields on alternate-screen scroll-back while streaming output continues translating without yielding", () => {
    const initial = [
      "Paragraph one explaining the plan.",
      "",
      "Paragraph two explaining the details.",
      "",
      "Paragraph three explaining the tests.",
      "",
      "Paragraph four explaining the result.",
      "",
      "Paragraph five explaining the next step.",
      "",
      "> prompt",
    ];
    const rig = makeHostRig({ lines: initial, scroll: null });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupeSpec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe = rig.session.createLoupe(loupeSpec.props);
    loupe.start(loupeSpec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    const dispatchesBefore = rig.dispatched.length;

    // Streaming output shifts content UP (older top rows leave, new prose arrives at bottom): NO yield!
    const streamed = [
      ...initial.slice(2, -1),
      "Paragraph six newly streamed from the agent.",
      "",
      "> prompt",
    ];
    rig.setLines(streamed, null);
    rig.advance(SESSION_TIMING.pollMs);
    assert.equal(loupe.leaving, false, "streaming output shifting up must not yield");
    assert.equal(rig.session.state().yielded, false);
    assert.ok(rig.dispatched.length > dispatchesBefore, "streaming output continues dispatching work");

    // Scrolling back shifts content DOWN (older lines reappear at top): YIELDS!
    const scrolledBack = [
      "Older history line A.",
      "",
      ...streamed.slice(0, -2),
    ];
    rig.setLines(scrolledBack, null);
    rig.advance(SESSION_TIMING.pollMs);
    assert.equal(loupe.leaving, true, "alternate-screen scroll-back must yield");
    rig.advance(SESSION_TIMING.fadeOutMs);
    assert.equal(rig.session.state().yielded, true);
    assert.equal(rig.opened.some((o) => o.props.role === "paused"), true);
    loupe.close();
  });

  it("ignores Jump's own terminal scroll without self-yielding and moves Loupe onto the blocked menu", async () => {
    const historyLines = [
      ...Array.from({ length: 45 }, (_, i) => `Older line ${i + 1} of prose output.`),
      "",
      "Allow running the test suite?",
      "❯ 1. Yes, allow once",
      "  2. No, cancel",
    ];
    const total = historyLines.length;
    // Scrolled back near top (offset 0, len 36) so the blocked menu at bottom is off-screen below.
    const rig = makeHostRig({
      lines: historyLines,
      scroll: { total, offset: 0, len: 36, from_bottom: total - 36 },
      agentStatus: "blocked",
    });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupeSpec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe = rig.session.createLoupe(loupeSpec.props);
    loupe.start(loupeSpec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    assert.equal(loupe.projection.hud.blockedOutside, true);
    assert.ok(loupe.projection.blockedJump.scrollLines > 0);

    // Jump scrolls the terminal down and marks ownMove so the upcoming scroll does NOT self-yield.
    loupe.jump(rig.cx);
    const scrollRun = rig.runs.find((r) => r.command === "terminal.scroll");
    assert.ok(scrollRun && scrollRun.args.lines > 0);

    // Terminal reflects the scroll to the bottom; tick at wheelFollowMs sees menu and does NOT yield.
    rig.setLines(historyLines, { total, offset: total - 36, len: 36, from_bottom: 0 });
    rig.advance(SESSION_TIMING.wheelFollowMs);
    assert.equal(loupe.leaving, false, "Jump's own scroll must not self-yield");
    assert.equal(rig.session.state().yielded, false);

    // Clicking a blocked choice sends hc keys and requests a refresh.
    loupe.choose("1", rig.cx);
    await Promise.all(rig.spawned);
    assert.deepEqual(rig.hcCalls[0]?.args, ["keys", "t1", "1"]);
    loupe.close();
  });

  it("yields on external normal-screen scroll once outside ownMove window", () => {
    const lines = Array.from({ length: 80 }, (_, i) => `History line ${i + 1} prose.`);
    const rig = makeHostRig({
      lines,
      scroll: { total: 80, offset: 44, len: 36, from_bottom: 0 },
    });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupeSpec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe = rig.session.createLoupe(loupeSpec.props);
    loupe.start(loupeSpec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });

    // Someone scrolls the terminal outside the Loupe from offset 44 to offset 20.
    rig.setLines(lines, { total: 80, offset: 20, len: 36, from_bottom: 24 });
    rig.advance(SESSION_TIMING.pollMs);
    assert.equal(loupe.leaving, true);
    rig.advance(SESSION_TIMING.fadeOutMs);
    assert.equal(rig.session.state().yielded, true);
    loupe.close();
  });

  it("opens the Paused Pill when external scroll triggers moved Yield on a reopened Loupe's first tick", () => {
    const lines = Array.from({ length: 80 }, (_, i) => `History line ${i + 1} prose.`);
    const rig = makeHostRig({
      lines,
      scroll: { total: 80, offset: 44, len: 36, from_bottom: 0 },
    });
    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    const loupe1Spec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe1 = rig.session.createLoupe(loupe1Spec.props);
    loupe1.start(loupe1Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    loupe1.close();

    // Terminal scrolls externally while the replacement Loupe has not ticked yet (projection === null).
    rig.setLines(lines, { total: 80, offset: 20, len: 36, from_bottom: 24 });
    const loupe2Spec = { id: "ov-reopened", props: { ...loupe1Spec.props, overlay: "ov-reopened" } };
    const loupe2 = rig.session.createLoupe(loupe2Spec.props);
    assert.equal(loupe2.projection, null);

    loupe2.start(loupe2Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    assert.equal(loupe2.leaving, true);
    rig.advance(SESSION_TIMING.fadeOutMs);

    const pill = rig.opened.find((o) => o.props.role === "paused");
    assert.ok(pill, "first-tick moved Yield must open Paused Pill instead of silently dropping Loupe");
    assert.equal(rig.session.state().yielded, true);
    assert.equal(rig.session.state().open, true);
    assert.ok(rig.closed.includes(loupe2Spec.id));
    loupe2.close();
  });
});

describe("End-to-end integration: real Loupe Session + real Translation Runtime + real Loupe Engine", () => {
  it("coordinates opener-hold gating, projection, dispatch, caching, Yield, settle, and reopen end to end", async () => {
    const fetchCalls = [];
    let clockRef = () => 10_000;
    const store = {
      async loadCredentials() {
        return { provider: "v2", apiKey: "k-integration" };
      },
      async saveCredentials() {},
      async loadCache() {
        return [];
      },
      async saveCache() {},
      async loadSettings() {
        return DEFAULT_SETTINGS;
      },
      async saveSettings() {},
      async loadUsage() {
        return null;
      },
      async saveUsage() {},
    };

    const runtime = createTranslationRuntime({
      store,
      fetch: async (url, options) => {
        const body = JSON.parse(options.body);
        fetchCalls.push({ url, q: body.q });
        return {
          status: 200,
          ok: true,
          json: async () => ({
            data: { translations: body.q.map((text) => ({ translatedText: `译:${text}` })) },
          }),
        };
      },
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
      spawn: (task) => {
        task(null);
      },
      now: () => clockRef(),
      layoutName: () => "main",
    });

    const pad = Array.from({ length: 24 }, () => "");
    const paragraphA = "The coding agent finished updating the build script.";
    const paragraphB = "All integration tests are now ready to verify.";
    const rig = makeHostRig({
      lines: [...pad, paragraphA],
      runtime,
    });
    clockRef = () => rig.now();

    // 1. Launcher opens Loupe and holds opener; Loupe starts and triggers hydration.
    rig.session.runLauncher("launcher-1", rig.cx);
    const loupe1Spec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe1 = rig.session.createLoupe(loupe1Spec.props);
    loupe1.start(loupe1Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    await new Promise((r) => setImmediate(r));

    // Opener is still open (closeLauncher not run yet), so real Translation Runtime holds dispatch.
    rig.advance(SESSION_TIMING.pollMs);
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.length, 0, "opener hold blocks dispatch until launcher closes");

    // 2. Launcher closes -> releases opener hold -> next poll dispatches paragraphA and projects translation.
    rig.session.closeLauncher("launcher-1");
    rig.advance(SESSION_TIMING.pollMs);
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.length, 1);
    assert.deepEqual(fetchCalls[0].q, [paragraphA]);

    rig.advance(SESSION_TIMING.pollMs);
    const slotA = loupe1.projection.slots.find((s) => s.kind === "prose");
    assert.equal(slotA.state, "translated");
    assert.equal(slotA.runs.map((r) => r.text).join(""), `译:${paragraphA}`);

    // 3. Body click enters Yield -> Paused Pill opens -> user reveals paragraphB -> settles -> reopens.
    loupe1.pressBody({ position: { x: 400, y: 500 } });
    loupe1.releasePress(rig.cx);
    rig.advance(SESSION_TIMING.fadeOutMs);
    loupe1.close();

    const pillSpec = rig.opened.find((o) => o.props.role === "paused");
    const paused = rig.session.createPaused();
    paused.start(pillSpec.id, rig.cx);

    rig.setLines([...pad, paragraphA, "", paragraphB], { total: pad.length + 3, offset: 0, len: 36, from_bottom: 0 });
    rig.advance(YIELD_TIMING.pointerIdleMs);

    const loupe2Spec = rig.opened.filter((o) => o.props.role === "loupe")[1];
    assert.ok(loupe2Spec, "Paused Pill reopens Loupe once settled");
    const loupe2 = rig.session.createLoupe(loupe2Spec.props);
    loupe2.start(loupe2Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });

    // Before paused.close() runs, opener hold blocks dispatch for paragraphB, while paragraphA is already cached!
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.length, 1, "Paused Pill opener hold gates new dispatch until pill closes");
    const proseSlotsBefore = loupe2.projection.slots.filter((s) => s.kind === "prose");
    assert.equal(proseSlotsBefore[0].state, "translated", "paragraphA renders from cache immediately");
    assert.equal(proseSlotsBefore[1].state, "pending", "paragraphB waits for opener release");

    // Closing Paused Pill releases opener hold -> next poll dispatches ONLY paragraphB (cache hit on paragraphA).
    paused.close();
    rig.advance(SESSION_TIMING.pollMs);
    await new Promise((r) => setImmediate(r));
    assert.equal(fetchCalls.length, 2);
    assert.deepEqual(fetchCalls[1].q, [paragraphB]);

    rig.advance(SESSION_TIMING.pollMs);
    const proseSlotsAfter = loupe2.projection.slots.filter((s) => s.kind === "prose");
    assert.equal(proseSlotsAfter[0].state, "translated");
    assert.equal(proseSlotsAfter[1].state, "translated");
    assert.equal(proseSlotsAfter[1].runs.map((r) => r.text).join(""), `译:${paragraphB}`);

    loupe2.close();
  });

  it("abandons mid-flight fetches cleanly on Loupe close during reopen and retries from the replacement Loupe", async () => {
    let clockRef = () => 20_000;
    const pendingFetches = [];
    const runtime = createTranslationRuntime({
      store: {
        async loadCredentials() { return { provider: "v2", apiKey: "k-int" }; },
        async saveCredentials() {},
        async loadCache() { return []; },
        async saveCache() {},
        async loadSettings() { return DEFAULT_SETTINGS; },
        async saveSettings() {},
        async loadUsage() { return null; },
        async saveUsage() {},
      },
      fetch: (_url, options) => {
        const body = JSON.parse(options.body);
        return new Promise((resolve) => {
          pendingFetches.push({ body, resolve });
        });
      },
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
      spawn: (task) => { task(null); },
      now: () => clockRef(),
      layoutName: () => "main",
    });

    const pad = Array.from({ length: 24 }, () => "");
    const rig = makeHostRig({ lines: [...pad, "Paragraph being translated during drag."], runtime });
    clockRef = () => rig.now();

    rig.session.runLauncher("launcher-1", rig.cx);
    rig.advance(0);
    rig.session.closeLauncher("launcher-1");

    const loupe1Spec = rig.opened.find((o) => o.props.role === "loupe");
    const loupe1 = rig.session.createLoupe(loupe1Spec.props);
    loupe1.start(loupe1Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    await new Promise((r) => setImmediate(r));
    rig.advance(SESSION_TIMING.pollMs);
    await new Promise((r) => setImmediate(r));
    assert.equal(pendingFetches.length, 1);

    // Drag moves the Loupe while the first fetch is still pending -> loupe1 closes and abandons it.
    loupe1.pressBody({ position: { x: 400, y: 500 } });
    loupe1.movePress({ position: { x: 400, y: 480 }, pressed_button: "left" });
    loupe1.close();
    assert.equal(runtime.translationView().error, null, "abandonment sets no error");

    const gestureSpec = rig.opened.find((o) => o.props.role === "gesture");
    const gesture = rig.session.createGesture(gestureSpec.props);
    gesture.start(gestureSpec.id, gestureSpec.props);
    gesture.release(rig.cx);
    rig.advance(SESSION_TIMING.settleMs + SESSION_TIMING.settleReopenBufferMs);
    gesture.close();

    // Replacement Loupe retries immediately without waiting for the abandoned first fetch.
    const loupe2Spec = rig.opened.filter((o) => o.props.role === "loupe")[1];
    const loupe2 = rig.session.createLoupe(loupe2Spec.props);
    loupe2.start(loupe2Spec.id, { focusHandle: makeFocusHandle(), cx: rig.cx });
    await new Promise((r) => setImmediate(r));
    assert.equal(pendingFetches.length, 2, "replacement Loupe retries abandoned paragraph");

    pendingFetches[1].resolve({
      status: 200,
      ok: true,
      json: async () => ({ data: { translations: [{ translatedText: "译:Paragraph being translated during drag." }] } }),
    });
    await new Promise((r) => setImmediate(r));
    rig.advance(SESSION_TIMING.pollMs);

    const slot = loupe2.projection.slots.find((s) => s.kind === "prose");
    assert.equal(slot.state, "translated");
    assert.equal(runtime.translationView().error, null);
    loupe2.close();
  });
});
