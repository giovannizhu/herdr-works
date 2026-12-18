// Flush the controller's pending persistence from a view handler without blocking the frame.

export function flushAsync(controller, cx) {
  cx.spawn(async () => { try { await controller.flushPersistence?.(); } catch {} });
}

export function flushAndClose(controller, cx, close) {
  cx.spawn(async () => {
    try { await controller.flushPersistence?.(); } catch {} finally { close(); }
  });
}
