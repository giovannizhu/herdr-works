// Small helpers the mod's windows and views share: the window's zoom and size, the terminal
// font, opening a frameless window at a logical-px rect, the HUD-style text button, and a task
// that draws again when it ends.

import { div } from "gpui-kit";
import * as herdr from "herdr";

export const MOD = "translate";

// The terminal font when Herdr's settings name none.
const DEFAULT_FONT = "JetBrains Mono";
const DEFAULT_FONT_SIZE = 14;
// Px of slack before a window counts as moved (and is reopened at its new rect).
const RECT_TOLERANCE = 0.5;
const BUTTON_HEIGHT = 22;

/** Herdr's UI zoom (`settings().zoom`); window px = logical px × zoom. */
export function zoomOf(settings = herdr.settings?.()) {
  const zoom = Number(settings?.zoom);
  return zoom > 0 ? zoom : 1;
}

/** The Herdr window's size in window px, or null before it is known. */
export function readViewport() {
  try {
    const size = globalThis.window?.viewport_size?.();
    if (size?.width > 0 && size?.height > 0) return { width: Number(size.width), height: Number(size.height) };
  } catch {}
  return null;
}

/** The terminal's font family and size, which Shielded Spans and previews are drawn in. */
export function lookOf(settings = herdr.settings?.()) {
  return {
    fontFamily: typeof settings?.font_family === "string" ? settings.font_family : DEFAULT_FONT,
    fontSize: Number(settings?.font_size) > 0 ? Number(settings.font_size) : DEFAULT_FONT_SIZE,
  };
}

/** Whether two `{ x, y, width, height }` rects are the same within RECT_TOLERANCE. */
export function sameRect(a, b) {
  return Boolean(a && b) && ["x", "y", "width", "height"].every((k) => Math.abs(a[k] - b[k]) <= RECT_TOLERANCE);
}

/** Opens a keyless frameless window at `rect` (logical px) with `props`; returns its overlay id. */
export function openFrameless(rect, props, zoom = zoomOf()) {
  return herdr.openOverlay({
    mod: MOD,
    kind: "window",
    frame: "none",
    at: { x: rect.x * zoom, y: rect.y * zoom },
    width: rect.width,
    height: rect.height,
    props,
  });
}

/**
 * A small text button that never starts a Loupe drag: it acts on mouse down and stops the event.
 * Options: `solid` (the primary action), `disabled`, `textSize`.
 */
export function button(t, id, label, onPress, { solid = false, disabled = false, textSize = 12 } = {}) {
  return div()
    .id(id)
    .h(BUTTON_HEIGHT)
    .px(10)
    .flex()
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(5)
    .text_size(textSize)
    .whitespace_nowrap()
    .when(!disabled, (el) => el.cursor_pointer())
    .opacity(disabled ? 0.55 : 1)
    .bg(solid ? t.solid : t.raised)
    .text_color(solid ? t.solid_foreground : t.foreground)
    .hover((s) => s.bg(solid ? t.solid : t.hover))
    .on_mouse_down("left", (_event, cx) => {
      cx.stop_propagation();
      if (!disabled) onPress(cx);
    })
    .child(label);
}

/** Runs `job(acx)` in a task, then draws again unless the view has closed meanwhile (`closed()`). */
export function spawnThenNotify(cx, job, closed) {
  cx.spawn(async (acx) => {
    try {
      await job(acx);
    } finally {
      if (!closed()) acx.notify();
    }
  });
}
