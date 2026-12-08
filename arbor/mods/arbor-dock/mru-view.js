// Centered MRU Quick-Switcher dialog (`props().overlayMode === "mru"`, `kind: "dialog"`).
// Isolated from dock timers, drag runtime, and `nextCommand()` loops.
// Pre-selects index 1 (previous Session) when >= 2 live sessions exist, supports ArrowUp/ArrowDown/
// Tab/Shift+Tab/Enter/Escape and click-to-focus, and listens for repeat `arbor-dock.mru` advances
// via `shared("herdr-works.arbor.mruState")`.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { ACCENT_SWATCH_RADIUS, resolveAccentHex } from "./core/accent.js";
import { hexAlpha } from "./core/color.js";
import {
  HISTORY_POPUP_MAX_ITEMS,
  MRU_ACTIONS,
  MRU_KEY_CONTEXT,
  MRU_SHARED_STATE_KEY,
  formatNavShortcut,
  mruKeyBindings,
  resolveMruInitialIndex,
  resolveMruKeyAction,
  stepMruSelection,
} from "./core/dock-history.js";
import { DEFAULT_LOCALE, createTranslator, readSharedLocale } from "./core/i18n.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";
import { renderHistoryMenuPopup } from "./nav-view.js";
import { pillProgramIcon, pillStatusIndicator } from "./pill-view.js";

const stop = (_e, cx) => cx.stop_propagation();
let mruKeysBound = false;

export function initMruDialogOverlay({ herdr, cx, overlayProps = {} }) {
  if (herdr.checking?.() || !herdr.window()) {
    return { focusHandle: null, overlayId: overlayProps.overlay ?? null, sessionNonce: overlayProps.sessionNonce ?? null };
  }
  const focusHandle = cx.focus_handle?.() ?? null;
  if (!mruKeysBound && typeof cx.bind_keys === "function") {
    try {
      cx.bind_keys(mruKeyBindings());
      mruKeysBound = true;
    } catch {}
  }
  try {
    focusHandle?.focus?.();
  } catch {}

  const overlayId = overlayProps.overlay ?? null;
  const sessionNonce = overlayProps.sessionNonce ?? null;
  try {
    herdr.setShared?.(MRU_SHARED_STATE_KEY, {
      open: true,
      overlayId,
      sessionNonce,
      stepSeq: 0,
      ackSeq: 0,
    });
  } catch {}
  return { focusHandle, overlayId, sessionNonce };
}

export function clearMruSharedState(herdr, overlayId = null) {
  try {
    const cur = herdr.shared?.(MRU_SHARED_STATE_KEY);
    if (cur?.open && (!overlayId || !cur.overlayId || cur.overlayId === overlayId)) {
      herdr.setShared?.(MRU_SHARED_STATE_KEY, {
        open: false,
        overlayId: null,
        sessionNonce: null,
        stepSeq: 0,
        ackSeq: 0,
      });
    }
  } catch {}
}

export function releaseMruDialogOverlay({ herdr, focusHandle, scrollHandle, overlayId }) {
  clearMruSharedState(herdr, overlayId);
  try {
    focusHandle?.release?.();
  } catch {}
  try {
    scrollHandle?.release?.();
  } catch {}
}

function roleTagLabel(tr, role) {
  if (role === "current") return tr("dock.mru.tag.current");
  if (role === "previous") return tr("dock.mru.tag.previous");
  if (role === "pinned") return tr("dock.mru.tag.pinned");
  return tr("dock.mru.tag.tab");
}

function formatEntrySubtitle(entry) {
  const parts = [];
  if (entry.workspaceName) parts.push(entry.workspaceName);
  if (entry.branch) parts.push(`⎇ ${entry.branch}`);
  if (entry.machine) parts.push(entry.machine);
  if (entry.program?.name) parts.push(entry.program.name);
  return parts.join(" · ");
}

export function renderMruDialog({
  theme: t,
  entries = [],
  selectedIndex = -1,
  locale = DEFAULT_LOCALE,
  shortcutHint = "Ctrl+Tab",
  scrollHandle = null,
  focusHandle = null,
  onHoverRow,
  onSelectRow,
  onMoveSelection,
  onConfirm,
  onClose,
}) {
  const tr = createTranslator(locale);
  const list = Array.isArray(entries) ? entries : [];

  const header = h_flex()
    .flex_none()
    .w_full()
    .h(44)
    .px(SPACE.s8)
    .items_center()
    .justify_between()
    .gap(SPACE.s6)
    .border_b(1)
    .border_color(hexAlpha(t.border, "aa"))
    .child(
      div()
        .flex_none()
        .text_size(TYPE.md)
        .font_semibold()
        .text_color(t.foreground)
        .child(tr("dock.mru.title")),
    )
    .child(
      div()
        .min_w(0)
        .truncate()
        .text_size(TYPE.sm)
        .text_color(t.dim)
        .child(tr("dock.mru.hint", { shortcut: shortcutHint })),
    );

  const rows =
    list.length === 0
      ? [
          div()
            .id("arbor-mru-empty")
            .h(72)
            .flex()
            .items_center()
            .justify_center()
            .text_size(TYPE.md)
            .text_color(t.dim)
            .child(tr("dock.mru.empty")),
        ]
      : list.map((entry, idx) => {
          const isSelected = idx === selectedIndex;
          const iconColor = isSelected ? t.foreground : t.muted;
          const leadingIcon =
            pillProgramIcon(entry.program, 14, iconColor) ??
            svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(iconColor);
          const statusEl = pillStatusIndicator(t, entry.status, false);
          const subtitle = formatEntrySubtitle(entry);
          const tag = roleTagLabel(tr, entry.role);

          return h_flex()
            .id(`arbor-mru-row-${entry.tabId}`)
            .h(44)
            .px(SPACE.s6)
            .gap(SPACE.s4)
            .rounded(RADIUS.md)
            .flex_none()
            .items_center()
            .cursor_pointer()
            .bg(isSelected ? t.selected : t.popover)
            .hover((s) => s.bg(isSelected ? t.selected : t.hover))
            .on_hover((hovered, hoverCx) => {
              if (hovered) onHoverRow?.(idx, hoverCx);
            })
            .on_mouse_down("left", stop)
            .on_mouse_down("right", stop)
            .on_click((_e, clickCx) => {
              clickCx.stop_propagation();
              onSelectRow?.(entry, clickCx);
            })
            .child(
              div()
                .size(8)
                .rounded(ACCENT_SWATCH_RADIUS)
                .flex_none()
                .bg(resolveAccentHex(entry.accentKey, t)),
            )
            .child(leadingIcon)
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .gap(SPACE.s1)
                .child(
                  div()
                    .min_w(0)
                    .truncate()
                    .text_size(TYPE.md)
                    .font_medium()
                    .text_color(t.foreground)
                    .child(entry.title || tr("dock.fallback.terminal")),
                )
                .when(Boolean(subtitle), (col) =>
                  col.child(
                    div()
                      .min_w(0)
                      .truncate()
                      .text_size(TYPE.sm)
                      .text_color(t.dim)
                      .child(subtitle),
                  ),
                ),
            )
            .when(Boolean(statusEl), (row) => row.child(statusEl))
            .child(
              div()
                .flex_none()
                .h(20)
                .px(SPACE.s3)
                .rounded(RADIUS.sm)
                .flex()
                .items_center()
                .bg(isSelected ? t.raised : t.hover)
                .text_size(TYPE.xs)
                .text_color(isSelected ? t.foreground : t.muted)
                .child(tag),
            );
        });

  return v_flex()
    .id("arbor-dock-mru-dialog")
    .size_full()
    .min_h(0)
    .bg(t.popover)
    .text_color(t.foreground)
    .when(Boolean(focusHandle), (el) => el.track_focus(focusHandle))
    .key_context(MRU_KEY_CONTEXT)
    .on_action(MRU_ACTIONS.next, (_e, cx) => onMoveSelection?.(1, cx))
    .on_action(MRU_ACTIONS.prev, (_e, cx) => onMoveSelection?.(-1, cx))
    .on_key_down((e, keyCx) => {
      const action = resolveMruKeyAction(e);
      if (!action) return;
      keyCx.stop_propagation();
      if (action.type === "close") onClose?.();
      else if (action.type === "confirm") onConfirm?.(keyCx);
      else if (action.type === "move") onMoveSelection?.(action.delta, keyCx);
    })
    .child(header)
    .child(
      v_flex()
        .id("arbor-dock-mru-list")
        .flex_1()
        .min_h(0)
        .p(SPACE.s4)
        .gap(SPACE.s1)
        .overflow_y_scrollbar()
        .when(Boolean(scrollHandle), (el) => el.track_scroll(scrollHandle))
        .children(rows),
    );
}

export function initDockOverlay(view, herdr, cx, rawProps = {}) {
  view.overlayScroll = ScrollHandle.new();
  view.overlayFocus = null;
  view.overlayId = rawProps?.overlay ?? null;
  view.mruSelectedIndex = null;
  view.mruLastStepSeq = 0;
  if (view.overlayMode === "mru") {
    const initState = initMruDialogOverlay({ herdr, cx, overlayProps: rawProps });
    view.overlayFocus = initState.focusHandle;
    view.overlayId = initState.overlayId;
  } else if (!herdr.checking?.() && herdr.window()) {
    view.overlayFocus = cx.focus_handle?.() ?? null;
    try {
      view.overlayFocus?.focus?.();
    } catch {}
  }
}

export function closeDockOverlay(view, herdr) {
  if (view.overlayMode === "mru") {
    releaseMruDialogOverlay({
      herdr,
      focusHandle: view.overlayFocus,
      scrollHandle: view.overlayScroll,
      overlayId: view.overlayId,
    });
    return;
  }
  try {
    view.overlayFocus?.release?.();
  } catch {}
  try {
    view.overlayScroll?.release?.();
  } catch {}
}

export function renderDockOverlayView(view, herdr) {
  const t = herdr.theme();
  const win = herdr.window();
  const overlayProps = herdr.props?.() ?? view.overlayProps ?? {};
  const overlayId = overlayProps.overlay ?? view.overlayId ?? null;
  const vm = view.controller.project({
    home: herdr.home?.() ?? null,
    spaces: herdr.spaces(),
    panes: herdr.panes(),
    agents: herdr.agents(),
    layout: herdr.layout(),
    window: win,
    settings: herdr.settings(),
  });
  const locale = vm.locale ?? readSharedLocale(herdr);
  const closeSelf = () => {
    if (view.overlayMode === "mru") {
      clearMruSharedState(herdr, overlayId);
    }
    if (overlayId) herdr.closeOverlay?.(overlayId);
  };
  const focusAndClose = (entry) => {
    if (!entry) return;
    closeSelf();
    view.controller.focusSessionTarget(entry);
  };

  if (view.overlayMode === "history-menu") {
    const entries = view.controller.listMruEntries({
      mruOverride: overlayProps.mru,
      limit: HISTORY_POPUP_MAX_ITEMS,
      includeUnvisited: true,
    });
    return renderHistoryMenuPopup({
      theme: t,
      entries,
      locale,
      scrollHandle: view.overlayScroll,
      focusHandle: view.overlayFocus,
      onSelect: (entry) => focusAndClose(entry),
      onClose: closeSelf,
    });
  }

  const entries = view.controller.listMruEntries({
    mruOverride: overlayProps.mru,
    includeUnvisited: true,
  });
  if (view.mruSelectedIndex === null) {
    view.mruSelectedIndex = resolveMruInitialIndex(entries);
  } else if (entries.length === 0) {
    view.mruSelectedIndex = -1;
  } else if (view.mruSelectedIndex < 0 || view.mruSelectedIndex >= entries.length) {
    view.mruSelectedIndex = Math.min(entries.length - 1, Math.max(0, view.mruSelectedIndex));
  }

  const sharedMru = herdr.shared?.(MRU_SHARED_STATE_KEY);
  const stepSeq = Number(sharedMru?.stepSeq) || 0;
  if (
    sharedMru?.open === true &&
    (!overlayId || !sharedMru.overlayId || sharedMru.overlayId === overlayId) &&
    stepSeq > view.mruLastStepSeq
  ) {
    const delta = stepSeq - view.mruLastStepSeq;
    view.mruLastStepSeq = stepSeq;
    if (entries.length > 0) {
      view.mruSelectedIndex = stepMruSelection(view.mruSelectedIndex, entries.length, delta);
      try {
        view.overlayScroll?.scroll_to_item?.(view.mruSelectedIndex);
      } catch {}
    }
    if (Number(sharedMru.ackSeq) !== stepSeq) {
      try {
        herdr.setShared?.(MRU_SHARED_STATE_KEY, {
          ...sharedMru,
          ackSeq: stepSeq,
        });
      } catch {}
    }
  }

  const shortcutHint = formatNavShortcut(
    "arbor-dock.mru",
    herdr.keys?.() ?? [],
    win?.platform ?? "macos",
  );

  return renderMruDialog({
    theme: t,
    entries,
    selectedIndex: view.mruSelectedIndex,
    locale,
    shortcutHint,
    scrollHandle: view.overlayScroll,
    focusHandle: view.overlayFocus,
    onHoverRow: (idx, hoverCx) => {
      if (view.mruSelectedIndex !== idx) {
        view.mruSelectedIndex = idx;
        hoverCx.notify();
      }
    },
    onSelectRow: (entry) => focusAndClose(entry),
    onMoveSelection: (delta, keyCx) => {
      if (entries.length === 0) return;
      view.mruSelectedIndex = stepMruSelection(view.mruSelectedIndex, entries.length, delta);
      try {
        view.overlayScroll?.scroll_to_item?.(view.mruSelectedIndex);
      } catch {}
      keyCx.notify();
    },
    onConfirm: () => {
      const target =
        view.mruSelectedIndex >= 0 && view.mruSelectedIndex < entries.length
          ? entries[view.mruSelectedIndex]
          : null;
      if (target) focusAndClose(target);
      else closeSelf();
    },
    onClose: closeSelf,
  });
}
