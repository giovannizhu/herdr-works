// The Herdr window's size for Arbor views (CONTRIBUTING.md §5.3). GPUI exposes
// `viewport_size()` only on the ambient `window` global (gpui-kit `Window`), in window pixels;
// the callback `cx` (`Context`) has no such method. The ambient window throws outside a host
// call (render, event handlers, timers), so every read is guarded.
// Mirrored byte-for-byte in arbor-sidebar, arbor-dock, arbor-toast and arbor-pane (mirrors.json).

/** Window viewport size in window pixels, or null. */
export function readViewportSize(root = globalThis) {
  try {
    const size = root?.window?.viewport_size?.();
    const width = Number(size?.width);
    const height = Number(size?.height);
    if (width > 0 && height > 0) return { width, height };
  } catch {}
  return null;
}

/** `settings().zoom`, or 1 when it is missing or not a positive number. */
export function readZoom(settings) {
  const zoom = Number(settings?.zoom);
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

/** Window viewport size in logical pixels (window px / zoom), or null. */
export function readLogicalViewport(root = globalThis, zoom = 1) {
  const size = readViewportSize(root);
  if (!size) return null;
  const scale = Number(zoom) > 0 ? Number(zoom) : 1;
  return { width: size.width / scale, height: size.height / scale };
}
