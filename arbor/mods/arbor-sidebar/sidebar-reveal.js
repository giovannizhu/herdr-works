// Arbor Sidebar sub-view helper: "Reveal in Sidebar" (Quick Switcher Cmd/Ctrl+Enter on a
// Dormant Workspace). The dialog is a separate overlay instance, so the request arrives through
// `shared("herdr-works.arbor.reveal")`. Render only schedules the deferred, idempotent consumption
// (controller.takeReveal expands the path and a collapsed rail); the scroll runs on a timer too.

const HIGHLIGHT_REPAINT_MS = 2600; // just after core's 2.5 s highlight window

export function createRevealState() {
  return { armed: false, scrollKey: null, rowIndex: null };
}

/** Render-time hook: schedule consumption of a pending reveal (one pending timer at a time). */
export function scheduleReveal({ state, controller, snapshot, isClosed, cx }) {
  if (state.armed || !cx?.timer || !controller.hasPendingReveal?.()) return;
  state.armed = true;
  cx.timer.after(0, (takeCx) => {
    state.armed = false;
    if (isClosed()) return;
    const res = controller.takeReveal(snapshot());
    if (!res) return;
    state.scrollKey = res.workspaceKey;
    takeCx.notify();
    takeCx.timer.after(HIGHLIGHT_REPAINT_MS, (fadeCx) => {
      if (!isClosed()) fadeCx.notify();
    });
  });
}

/** Record the tree row index of the Workspace being revealed while rows are built. */
export function noteRevealRow(state, workspaceKey, rowIndex) {
  if (state.scrollKey && state.scrollKey === workspaceKey) state.rowIndex = rowIndex;
}

/** After the tree rows exist: scroll the revealed row into view once, off the render pass. */
export function scrollRevealIntoView(state, scroll, cx) {
  if (!state.scrollKey || state.rowIndex === null || !cx?.timer) return;
  const index = state.rowIndex;
  state.scrollKey = null;
  state.rowIndex = null;
  cx.timer.after(0, () => {
    try {
      scroll?.scroll_to_item?.(index);
    } catch {}
  });
}
