// Arbor two-mode dialog (`props().overlayMode === "switcher"`): Quick Switcher + Folder Navigator.
// A thin GPUI view over the GPUI-free session from `controller.createNavigator(...)`
// (core/navigator.js). Keyboard: Up/Down select, Tab completes into a folder (Shift+Tab goes up),
// Enter = Start Primary Agent / focus, Alt+Enter = Open Terminal, Cmd/Ctrl+Enter = Add to Sidebar Only
// (Reveal in Sidebar for a Dormant Workspace in Quick Switcher).

import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { createTranslator, normalizeLocale } from "./core/i18n.js";
import {
  SWITCHER_ACTIONS,
  SWITCHER_KEY_CONTEXT,
  buildSwitcherDisplayEntries,
  navigatorDisplayIndexForSelection,
  releaseRetiredInputs,
  resolveLandingKey,
  resolveSwitcherPlaceholders,
  switcherDisplayIndexForSelection,
  switcherKeyBindings,
  syncSwitcherSearchInput,
} from "./core/navigator-model.js";
import { renderBody, renderFooter, renderNewFolderBar } from "./switcher-rows.js";
import { RADIUS, SPACE, TYPE, disabledInk } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();
const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
// Submit is deferred a beat so an ancestor key_down carrying Alt / Cmd wins the (idempotent) landing.
const SUBMIT_DEFER_MS = 40;

function resolveLocale(controller) {
  return normalizeLocale(controller?.registry?.getSettings?.()?.locale);
}

// ---------------------------------------------------------------------------
// Lifecycle (called from main.js init / close; InputState only lives in init or handlers)
// ---------------------------------------------------------------------------

let switcherKeysBound = false;

function refreshSearchInput(
  sw,
  overlayState,
  { preserveSelection = false, refocus = false, deferRelease = false, cx = null } = {},
) {
  const controller = sw.controller;
  const locale = resolveLocale(controller);
  sw.nav.setLocale(locale);
  const mode = sw.nav.view().mode;
  return syncSwitcherSearchInput(sw, {
    locale,
    mode,
    value: sw.nav.inputValue(),
    createInput: (opts) => InputState.new(opts),
    preserveSelection,
    refocus,
    deferRelease,
    scheduleRelease: cx?.timer?.after
      ? (fn) => cx.timer.after(0, fn)
      : null,
    onChange: (_e, changeCx, input) => {
      const pending = sw.nav.setInput(input.value());
      refreshSearchInput(sw, overlayState, {
        preserveSelection: true,
        refocus: true,
        deferRelease: true,
        cx: changeCx,
      });
      settle(sw, pending, changeCx, overlayState);
    },
    onSubmit: (ev, submitCx) => {
      if (sw.nav.view().newFolder.open) return;
      const action = ev?.secondary ? "sidebar" : "agent";
      submitCx.timer.after(SUBMIT_DEFER_MS, (timerCx) => landSelected(sw, controller, action, timerCx));
    },
  });
}

function attachFolderInput(sw, overlayState, locale, initialValue = "") {
  const prev = sw.folderInput;
  const { newFolder } = resolveSwitcherPlaceholders(locale, "navigator");
  const folderInput = InputState.new({ placeholder: newFolder, value: initialValue });
  sw.folderInput = folderInput;
  sw.folderInputLocale = locale;

  folderInput.on("submit", (_e, submitCx) => {
    if (sw.folderInput !== folderInput) return;
    createFolder(sw, submitCx, overlayState);
  });

  if (prev) {
    try {
      prev.release?.();
    } catch {}
  }
  return folderInput;
}

export function initSwitcherOverlay({ herdr, controller, overlayState, overlayProps = {}, cx, isClosed, snapshot }) {
  const platform = herdr.window?.()?.platform ?? null;
  const locale = resolveLocale(controller);
  const nav = controller.createNavigator({
    mode: overlayProps.switcherMode === "navigator" ? "navigator" : "switcher",
    machine: overlayProps.machine ?? null,
    path: overlayProps.path ?? null,
    query: overlayProps.query ?? "",
    getSnapshot: snapshot,
  });
  nav.setLocale(locale);

  const sw = {
    nav,
    controller,
    input: null,
    folderInput: null,
    retiredInputs: [],
    inputLocale: null,
    inputMode: null,
    folderInputLocale: locale,
    platform,
    isClosed,
    close: null,
  };
  overlayState.switcher = sw;

  refreshSearchInput(sw, overlayState);
  attachFolderInput(sw, overlayState, locale);

  // The keymap is app-wide, so install the Tab bindings once per mod VM, not per dialog open.
  if (!switcherKeysBound && typeof cx.bind_keys === "function") {
    try {
      cx.bind_keys(switcherKeyBindings());
      switcherKeysBound = true;
    } catch {}
  }
  sw.input.focus();
  cx.timer.after(600, () => {
    if (!isClosed()) (nav.view().newFolder.open ? sw.folderInput : sw.input)?.focus();
  });
  settle(sw, nav.start(), cx, overlayState);
  cx.spawn(async (spawnCx) => {
    const changed = await nav.refreshMachines();
    if (changed && !isClosed()) spawnCx.notify();
  });
}

export function releaseSwitcherOverlay(overlayState) {
  const sw = overlayState?.switcher;
  if (!sw) return;
  overlayState.switcher = null;
  releaseRetiredInputs(sw);
  try {
    sw.input?.release?.();
  } catch {}
  try {
    sw.folderInput?.release?.();
  } catch {}
}

function syncInput(sw) {
  const want = sw.nav.inputValue();
  if (sw.input.value() === want) return;
  sw.input.set_value(want);
  sw.input.set_selected_range({ start: want.length, end: want.length });
}

function scrollToSelection(sw, overlayState) {
  try {
    const view = sw.nav.view();
    const scrollIdx =
      view.mode === "switcher"
        ? switcherDisplayIndexForSelection(
            buildSwitcherDisplayEntries(view.results, view.input, view.locale),
            view.selected,
          )
        : navigatorDisplayIndexForSelection(view, view.selected);
    overlayState?.scrollHandle?.scroll_to_item(scrollIdx);
  } catch {}
}

// Re-render now, then again once an async listing settles (stale results are dropped in core).
function settle(sw, promise, cx, overlayState) {
  syncInput(sw);
  cx.notify();
  if (!promise) return;
  cx.spawn(async (spawnCx) => {
    try {
      await promise;
    } catch {}
    if (sw.isClosed()) return;
    syncInput(sw);
    scrollToSelection(sw, overlayState);
    spawnCx.notify();
  });
}

function landSelected(sw, controller, action, cx, index = undefined) {
  if (!action || sw.isClosed() || sw.nav.isLanding()) return;
  const pending = sw.nav.land(action, index);
  cx.spawn(async (spawnCx) => {
    let res = null;
    try {
      res = await pending;
    } catch {}
    if (res) {
      try {
        await controller.flushPersistence?.();
      } catch {}
      sw.close?.();
      return;
    }
    if (!sw.isClosed()) spawnCx.notify();
  });
}

function createFolder(sw, cx, overlayState) {
  const name = sw.folderInput.value();
  const pending = sw.nav.createFolder(name);
  cx.spawn(async (spawnCx) => {
    let ok = false;
    try {
      ok = await pending;
    } catch {}
    if (sw.isClosed()) return;
    if (ok) {
      sw.folderInput.set_value("");
      sw.input.focus();
    }
    syncInput(sw);
    scrollToSelection(sw, overlayState);
    spawnCx.notify();
  });
  cx.notify();
}

function openNewFolderBar(sw, controller, overlayState, cx) {
  const locale = resolveLocale(controller);
  sw.nav.setLocale(locale);
  if (sw.folderInputLocale !== locale) {
    attachFolderInput(sw, overlayState, locale, sw.folderInput?.value?.() ?? "");
  }
  sw.nav.openNewFolder(true);
  sw.folderInput.focus();
  cx.notify();
}

function pickSystemFolder(sw, controller, overlayState, cx) {
  const locale = resolveLocale(controller);
  sw.nav.setLocale(locale);
  settle(sw, sw.nav.pickSystemFolder({ locale }), cx, overlayState);
}

// Tab completes the selection (or browses into it); Shift+Tab goes to the parent folder.
function tabComplete(sw, overlayState, toParent, cx) {
  const nav = sw.nav;
  const view = nav.view();
  if (view.newFolder.open) return;
  const pending = toParent && view.mode === "navigator" ? nav.goUp() : nav.complete();
  refreshSearchInput(sw, overlayState, { refocus: true });
  sw.input.focus();
  settle(sw, pending, cx, overlayState);
}

function handleKeyDown(sw, controller, overlayState, e, cx) {
  const nav = sw.nav;
  const view = nav.view();
  const key = String(e?.key ?? "").toLowerCase();
  if (view.newFolder.open) {
    if (key === "escape") {
      nav.openNewFolder(false);
      refreshSearchInput(sw, overlayState, { refocus: true });
      sw.input.focus();
      cx.stop_propagation();
      cx.notify();
    }
    return;
  }
  if (key === "escape") {
    cx.stop_propagation();
    sw.close?.();
    return;
  }
  if (key === "up" || key === "down") {
    nav.moveSelection(key === "up" ? -1 : 1);
    scrollToSelection(sw, overlayState);
    cx.stop_propagation();
    cx.notify();
    return;
  }
  if (key === "tab") {
    cx.stop_propagation();
    tabComplete(sw, overlayState, Boolean(e.modifiers?.shift), cx);
    return;
  }
  const action = resolveLandingKey(e, sw.platform);
  if (action) {
    cx.stop_propagation();
    landSelected(sw, controller, action, cx);
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function modeTabs(t, tr, sw, controller, overlayState, mode) {
  const tab = (key, label) => {
    const selected = mode === key;
    return div()
      .id(`arbor-switcher-tab-${key}`)
      .h(26)
      .px(SPACE.s6)
      .rounded(RADIUS.md)
      .flex()
      .items_center()
      .cursor_pointer()
      .text_size(TYPE.md)
      .border(1)
      .when(selected, (el) => el.bg(t.selected ?? t.hover).border_color(t.accent).font_medium().text_color(t.foreground))
      .when(!selected, (el) =>
        el.border_color("#00000000").text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)),
      )
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => {
        const pending = sw.nav.setMode(key);
        refreshSearchInput(sw, overlayState, { refocus: true });
        settle(sw, pending, cx, overlayState);
        sw.input.focus();
      })
      .child(label);
  };
  return h_flex()
    .p(SPACE.s1)
    .gap(SPACE.s2)
    .rounded(RADIUS.lg)
    .bg(t.chrome)
    .border(1)
    .border_color(t.border)
    .child(tab("switcher", tr("switcher.tab.quickSwitcher")))
    .child(tab("navigator", tr("switcher.tab.folderNavigator")));
}

function renderHeader(t, tr, sw, controller, overlayState, view) {
  return h_flex()
    .id("arbor-switcher-header")
    .flex_none()
    .px(SPACE.s6)
    .pt(SPACE.s6)
    .pb(SPACE.s4)
    .gap(SPACE.s4)
    .items_center()
    .child(modeTabs(t, tr, sw, controller, overlayState, view.mode))
    .child(div().flex_1())
    .child(
      div()
        .id("arbor-switcher-esc")
        .px(SPACE.s3)
        .py(SPACE.s1)
        .rounded(RADIUS.sm)
        .text_size(TYPE.sm)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => sw.close?.())
        .child("Esc"),
    );
}

function renderInputRow(t, tr, sw, overlayState, view) {
  const navigator = view.mode === "navigator";
  return h_flex()
    .id("arbor-switcher-input-row")
    .flex_none()
    .mx(SPACE.s6)
    .h(36)
    .px(SPACE.s4)
    .gap(SPACE.s4)
    .items_center()
    .rounded(RADIUS.lg)
    .border(1)
    .border_color(t.accent)
    .bg(t.background)
    .child(svg(ICON(navigator ? "folder" : "search")).size(14).flex_none().text_color(t.dim))
    .child(Input.new(sw.input).flex_1().min_w(0).h_full().text_size(TYPE.md).text_color(t.foreground))
    .when(navigator, (el) =>
      el.child(
        div()
          .id("arbor-switcher-hidden-toggle")
          .h(22)
          .px(SPACE.s3)
          .flex_none()
          .rounded(RADIUS.sm)
          .flex()
          .items_center()
          .cursor_pointer()
          .text_size(TYPE.sm)
          .font_medium()
          .text_color(view.showHidden ? t.foreground : t.dim)
          .when(view.showHidden, (b) => b.bg(t.hover))
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip(view.showHidden ? tr("navigator.hidden.hideTooltip") : tr("navigator.hidden.showTooltip"))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            sw.nav.toggleHidden();
            cx.notify();
          })
          .child(".*"),
      ),
    );
}

function renderMachinePills(t, tr, sw, overlayState, view) {
  return h_flex()
    .id("arbor-switcher-machines")
    .flex_none()
    .px(SPACE.s6)
    .pt(SPACE.s4)
    .gap(SPACE.s3)
    .flex_wrap()
    .children(
      view.machines.map((m) => {
        const selected = (m.id ?? null) === (view.machine ?? null);
        const tooltip = m.reachable
          ? tr("navigator.machine.browseTooltip", { machine: m.label })
          : m.state === "connecting"
            ? tr("navigator.machine.connectingTooltip", { machine: m.label })
            : tr("navigator.machine.unreachableTooltip", { machine: m.label });
        return h_flex()
          .id(`arbor-switcher-machine-${m.id ?? "local"}`)
          .h(24)
          .px(SPACE.s4)
          .gap(SPACE.s2)
          .items_center()
          .rounded(RADIUS.pill)
          .border(1)
          .text_size(TYPE.sm)
          .border_color(selected ? t.accent : t.border)
          .when(selected, (el) => el.bg(t.selected ?? t.hover).text_color(t.foreground).font_medium())
          .when(!selected && m.reachable, (el) =>
            el.text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)),
          )
          .when(!m.reachable, (el) => el.text_color(disabledInk(t)))
          .tooltip(tooltip)
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            if (!m.reachable) return;
            settle(sw, sw.nav.selectMachine(m.id), cx, overlayState);
          })
          .child(svg(ICON(m.id === null ? "monitor" : "server")).size(11).flex_none())
          .child(m.label)
          .when(!m.reachable, (el) =>
            el.child(
              div()
                .text_size(TYPE.xs)
                .text_color(t.dim)
                .child(
                  m.state === "connecting"
                    ? tr("navigator.machine.stateConnecting")
                    : tr("navigator.machine.stateOffline"),
                ),
            ),
          );
      }),
    );
}

function renderBreadcrumbs(t, tr, sw, controller, overlayState, view) {
  const crumbs = view.breadcrumbs ?? [];
  const items = [];
  crumbs.forEach((c, i) => {
    const last = i === crumbs.length - 1;
    if (i > 0 && crumbs[i - 1].label !== "/") {
      items.push(div().flex_none().text_color(t.dim).child("/"));
    }
    items.push(
      div()
        .id(`arbor-switcher-crumb-${i}`)
        .flex_none()
        .px(SPACE.s2)
        .h(20)
        .rounded(RADIUS.sm)
        .flex()
        .items_center()
        .cursor_pointer()
        .text_color(last ? t.foreground : t.muted)
        .when(last, (el) => el.font_medium())
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
          settle(sw, sw.nav.navigateTo(c.path), cx, overlayState);
          sw.input.focus();
        })
        .child(c.label),
    );
  });
  const trail = h_flex()
    .flex_1()
    .min_w(0)
    .gap(SPACE.s1)
    .items_center()
    .overflow_hidden()
    .children(items)
    .when(view.listing?.status === "loading", (el) =>
      el.child(svg(ICON("spinner")).ml(SPACE.s3).size(11).flex_none().text_color(t.dim).spin(900)),
    );
  return h_flex()
    .id("arbor-switcher-crumbs")
    .flex_none()
    .px(SPACE.s6)
    .pt(SPACE.s4)
    .gap(SPACE.s4)
    .items_center()
    .text_size(TYPE.md)
    .child(trail)
    .when(view.canPickSystem, (el) =>
      el.child(
        h_flex()
          .id("arbor-switcher-system-picker")
          .h(22)
          .px(SPACE.s4)
          .gap(SPACE.s2)
          .flex_none()
          .items_center()
          .rounded(RADIUS.sm)
          .border(1)
          .border_color(t.border)
          .bg(t.raised)
          .cursor_pointer()
          .text_size(TYPE.sm)
          .text_color(t.foreground)
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => pickSystemFolder(sw, controller, overlayState, cx))
          .child(svg(ICON("folder")).size(11).flex_none().text_color(t.muted))
          .child(tr("navigator.action.systemPicker")),
      ),
    );
}

export function renderSwitcherDialog({ overlayState, theme: t, controller, close }) {
  const sw = overlayState?.switcher;
  if (!sw) return div().size_full().bg(t.popover);
  sw.close = close;
  const locale = resolveLocale(controller);
  sw.nav.setLocale(locale);
  const tr = createTranslator(locale);
  const view = sw.nav.view(locale);
  const navigator = view.mode === "navigator";
  return v_flex()
    .id("arbor-switcher")
    .size_full()
    .min_h(0)
    .bg(t.popover)
    .text_color(t.foreground)
    .when(Boolean(overlayState.focusHandle), (el) => el.track_focus(overlayState.focusHandle))
    .key_context(SWITCHER_KEY_CONTEXT)
    .on_action(SWITCHER_ACTIONS.complete, (_e, cx) => tabComplete(sw, overlayState, false, cx))
    .on_action(SWITCHER_ACTIONS.parent, (_e, cx) => tabComplete(sw, overlayState, true, cx))
    .on_key_down((e, cx) => handleKeyDown(sw, controller, overlayState, e, cx))
    .child(renderHeader(t, tr, sw, controller, overlayState, view))
    .child(renderInputRow(t, tr, sw, overlayState, view))
    .when(navigator, (el) => el.child(renderMachinePills(t, tr, sw, overlayState, view)))
    .when(navigator, (el) => el.child(renderBreadcrumbs(t, tr, sw, controller, overlayState, view)))
    .child(
      renderBody(t, tr, sw, controller, overlayState, view, {
        onLandSelected: landSelected,
        onSettle: settle,
        onOpenNewFolder: openNewFolderBar,
      }),
    )
    .when(navigator && view.newFolder.open, (el) =>
      el.child(renderNewFolderBar(t, tr, sw, overlayState, view, { onCreateFolder: createFolder })),
    )
    .child(
      renderFooter(t, tr, sw, controller, overlayState, view, {
        onLandSelected: landSelected,
      }),
    );
}
