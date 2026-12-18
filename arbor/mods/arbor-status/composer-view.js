// arbor-status's composer roles: the Bars & Detectors Settings Extension body that Arbor Settings
// embeds below its own header and tab bar (ADR 0017), and the standalone composer dialog that
// `mod.open {name: "arbor-status"}` shows with its own header (ADR 0019). It owns the composer's
// focus, scroll, drag and Reset Confirm Guard; every edit goes to the Canopy Store. It also draws
// the status bar's composer gear, the dialog's entry point when no Arbor sidebar is mounted.

import { div, svg } from "gpui-kit";
import { ScrollHandle, Scrollbar, h_flex, v_flex } from "gpui-base";
import { createTranslator } from "./core/i18n.js";
import { createConfirmGuard, viewGuardPorts } from "./core/confirm-guard.js";
import { createCanopyComposerActions } from "./core/canopy-composer-actions.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";
import {
  flushAndClose,
  handleCanopyWindowMouseMove,
  handleCanopyWindowMouseUp,
  renderCanopyFooter,
  renderCanopyTabBody,
} from "./settings-canopy.js";

const FOCUS_DELAY_MS = 120;

/**
 * The composer's per-view state. `getZoom` reads Herdr's UI zoom so drag math works in
 * logical pixels (CONTRIBUTING.md §5.3).
 */
export function createComposerMount(cx, { store, getZoom }) {
  return {
    composer: createCanopyComposerActions(store),
    focusHandle: cx.focus_handle(),
    scrollHandle: ScrollHandle.new(),
    canopyResetGuard: createConfirmGuard(viewGuardPorts(cx)),
    canopyDrag: null,
    getZoom,
    focusTimer: null,
  };
}

/** Focus the composer once it is on screen so Esc reaches it without a click. */
export function focusComposerSoon(state, cx) {
  if (!state || state.focusTimer) return;
  state.focusTimer = cx.timer.after(FOCUS_DELAY_MS, () => {
    try {
      state.focusHandle?.focus?.();
    } catch {}
  });
}

export function disposeComposerMount(state) {
  if (!state) return;
  try {
    state.focusTimer?.cancel?.();
  } catch {}
  state.focusTimer = null;
  state.canopyDrag = null;
  state.canopyResetGuard?.dispose?.();
  try {
    state.scrollHandle?.release?.();
  } catch {}
  state.scrollHandle = null;
}

/**
 * Esc cancels a drag, then disarms Reset, then flushes and closes the composer's surface:
 * Arbor Settings or the standalone dialog.
 */
export function handleComposerKeyDown(e, cx, { state, close }) {
  if (String(e?.key ?? "").toLowerCase() !== "escape") return false;
  cx?.stop_propagation?.();
  if (state?.canopyDrag) {
    state.canopyDrag = null;
    cx?.notify?.();
    return true;
  }
  if (state?.canopyResetGuard?.clear()) {
    cx?.notify?.();
    return true;
  }
  flushAndClose(state.composer, cx, close);
  return true;
}

export function renderComposerMount({ state, theme: t, locale, close, header = null }) {
  const composer = state.composer;
  return v_flex()
    .id("arbor-canopy-composer")
    .size_full()
    .min_h(0)
    .bg(t.popover)
    .text_size(TYPE.md)
    .when(Boolean(state.focusHandle), (el) => el.track_focus(state.focusHandle))
    .on_key_down((e, keyCx) => handleComposerKeyDown(e, keyCx, { state, close }))
    .on_window_mouse_move((e, moveCx) => handleCanopyWindowMouseMove(e, moveCx, { overlayState: state, composer }))
    .on_window_mouse_up("left", (e, upCx) => handleCanopyWindowMouseUp(e, upCx, { overlayState: state, composer }))
    .when(Boolean(header), (el) => el.child(header))
    .child(
      div()
        .flex_1().min_h(0).relative()
        .child(
          v_flex()
            .id("arbor-canopy-composer-body")
            .absolute().inset_0().px(SPACE.s8).py(SPACE.s6).overflow_y_scroll()
            .when(Boolean(state.scrollHandle), (el) => el.track_scroll(state.scrollHandle))
            .child(renderCanopyTabBody({ overlayState: state, theme: t, composer, locale })),
        )
        .child(Scrollbar.vertical("arbor-canopy-composer-body").mode("always").absolute().inset_0()),
    )
    .child(renderCanopyFooter({ overlayState: state, theme: t, composer, locale }));
}

const stop = (_e, cx) => cx.stop_propagation();

/** The standalone dialog: its own header (title, Esc hint, ×) above the same composer. */
export function renderComposerDialog({ state, theme: t, locale, close }) {
  const tr = createTranslator(locale);
  const header = h_flex()
    .id("arbor-canopy-dialog-header")
    .h(44).px(SPACE.s8).flex_none().items_center().justify_between()
    .border_b(1).border_color(t.border)
    .child(div().text_size(TYPE.lg).font_semibold().text_color(t.foreground).child(tr("canopy.dialog.title")))
    .child(
      h_flex().items_center().gap(SPACE.s4)
        .child(
          div()
            .h(20).px(SPACE.s3).rounded(RADIUS.sm).flex().items_center().justify_center()
            .bg(t.raised).border(1).border_color(t.border)
            .text_size(TYPE.xs).text_color(t.dim)
            .child("Esc"),
        )
        .child(
          div()
            .id("arbor-canopy-dialog-close")
            .size(24).rounded(RADIUS.md).flex().items_center().justify_center().cursor_pointer()
            .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_mouse_down("left", stop)
            .on_click((_e, clickCx) => {
              state.canopyResetGuard?.clear();
              flushAndClose(state.composer, clickCx, close);
            })
            .child(svg("mods/workspace-chrome/x.svg").size(13)),
        ),
    );
  return renderComposerMount({ state, theme: t, locale, close, header });
}

/** The status bar's far-right gear: opens the composer dialog through the manifest's overlay. */
export function renderComposerGear({ theme: t, tr, open }) {
  return div()
    .id("arbor-status-composer-gear")
    .flex_none()
    .size(20)
    .rounded(RADIUS.sm)
    .flex()
    .items_center()
    .justify_center()
    .cursor_pointer()
    .text_color(t.dim)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tr("status.customize.tooltip"))
    .on_mouse_down("left", stop)
    .on_click((_e, clickCx) => {
      clickCx.stop_propagation();
      open();
    })
    .child(svg("mods/workspace-chrome/settings.svg").size(13));
}
