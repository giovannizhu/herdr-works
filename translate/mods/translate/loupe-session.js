// Production Herdr adapter for the shared Loupe Session (ADR 0003): wires Herdr host
// capabilities (overlays, focused terminal, rows, layout, viewport, timers, and Translation
// Runtime) into core/loupe-session.js at module scope so Loupe, Gesture, Marker, Settings, and
// Paused Pill windows share one authoritative session.

import * as herdr from "herdr";
import { readSharedLocale } from "./core/i18n.js";
import { createLoupeSession } from "./core/loupe-session.js";
import { closeComposer, composerOpen, syncComposer } from "./composer-window.js";
import { closeCard } from "./expand-card-window.js";
import { DIALOG_HEIGHT, DIALOG_WIDTH } from "./settings-dialog.js";
import { setupSignature } from "./setup-layers.js";
import { runtime } from "./translation-runtime.js";
import { MOD, readViewport } from "./view-kit.js";

export const session = createLoupeSession({
  mod: MOD,
  now: () => Date.now(),
  settings: () => herdr.settings?.() ?? {},
  viewport: () => readViewport(),
  layout: () => herdr.layout?.() ?? null,
  layoutOptions: () => herdr.layoutOptions?.() ?? {},
  focused: () => herdr.focused?.() ?? null,
  panes: () => herdr.panes?.() ?? [],
  windowVisible: () => {
    if (herdr.checking?.()) return false;
    const win = herdr.window?.();
    return Boolean(win) && win.visible !== false;
  },
  sharedLocale: () => readSharedLocale(herdr),
  setupSignature: () => setupSignature(),
  composerOpen: () => composerOpen(),
  syncComposer: (projection) => syncComposer(projection),
  closeComposer: () => closeComposer(),
  closeCard: () => closeCard(),
  dialogSize: { width: DIALOG_WIDTH, height: DIALOG_HEIGHT },
  terminalRows: (terminal, from, count) => herdr.terminalRows(terminal, from, count),
  openOverlay: (spec) => herdr.openOverlay(spec),
  closeOverlay: (id) => herdr.closeOverlay(id),
  run: (command, args) => herdr.run(command, args),
  hc: (args) => herdr.hc(args),
  after: (cx, ms, fn) => cx.timer.after(ms, fn),
  every: (cx, ms, fn) => cx.timer.every(ms, fn),
  spawn: (cx, task) => cx.spawn(async (acx) => task({ sleep: (ms) => acx.sleep(ms) })),
  notify: (cx) => cx?.notify?.(),
  runtime,
});
