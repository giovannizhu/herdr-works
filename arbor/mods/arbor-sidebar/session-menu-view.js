// Arbor Sidebar sub-view: the Session right-click menu ("session-menu" popup).
// Right-click a Session or Split Pane row (or a Narrow Rail puck) for:
//   Peek · Copy ▸ · Rename… | Split right · Split down | Mark as read · Restart agent · Pin | Close
// Copy ▸ swaps the popup to its Copy page (Path, Resume command, Title) inside the same fixed
// height; its ‹ row goes back (Escape closes the popup: Herdr's popup layer takes it first).
// Rename… displays a muted "Double-click" hint on Sidebar rows (omitted on Narrow Rail pucks,
// which never rename on double-click). The popup height is explicit (Herdr popup layout rule).
// A Focus Dock Session pill opens this popup with `origin: "dock"` and the dock's rows
// (core/dock-menu.js); rows that change dock state go back as a shared dock command.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { isSplitPaneKind, SESSION_MENU_LAYOUT } from "./core/session-rename.js";
import * as herdr from "herdr";
import { DOCK_COMMAND_KEY, dockCloseLabelKey, dockCloseTabIds, makeDockCommand } from "./core/dock-menu.js";
import { SEPARATOR, SESSION_COPY_ROWS, sessionCopyText, sessionMenuHeight, sessionMenuRows } from "./core/session-menu.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import {
  beginInlineRename,
  commitSessionRename,
  isEditing,
  renderInlineRenameInput,
} from "./session-rename-view.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();
const L = SESSION_MENU_LAYOUT;

/** Plain, serializable description of a live Session / split-pane agent for overlay props. */
export function sessionMenuTarget(session, extra = {}) {
  const program = session?.program
    ? { key: session.program.key ?? null, name: session.program.name ?? null }
    : null;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  return {
    kind: isSplitPaneKind(session?.kind) ? session.kind : "session",
    key: session?.key ?? session?.tabId ?? null,
    tabId: session?.tabId ?? null,
    spaceId: session?.spaceId ?? null,
    paneId: session?.paneId ?? null,
    address: session?.address ?? null,
    agentAddress: session?.agentAddress ?? null,
    terminal: session?.terminal ?? null,
    workspaceKey: session?.workspaceKey ?? null,
    machine: session?.machine ?? null,
    cwd: session?.cwd ?? null,
    folder: session?.folder ?? null,
    paneCount: num(session?.paneCount),
    title: session?.title ?? "",
    status: session?.status ?? null,
    doneStamp: num(session?.doneStamp),
    leadSeq: num(session?.leadSeq),
    program,
    ...extra,
  };
}

export function openSessionMenuOverlay(herdr, session, at = null, extra = {}) {
  if (!session || !herdr?.openOverlay) return null;
  const target = sessionMenuTarget(session, extra);
  return herdr.openOverlay({
    mod: "arbor-sidebar",
    kind: "popup",
    width: L.WIDTH,
    height: sessionMenuHeight(target),
    ...(at ? { at } : {}),
    props: { overlayMode: "session-menu", sessionTarget: target },
  });
}

/** Overlay init: look up the agent's resume command once, for Copy ▸ Resume command and Restart. */
export function initSessionMenuOverlay({ controller, overlayState, overlayProps, cx, snapshot, isClosed }) {
  const target = overlayProps?.sessionTarget ?? null;
  const menu = (overlayState.sessionMenu ??= {});
  menu.page = "main";
  menu.resume = undefined;
  if (!target || typeof controller?.resolveSessionResume !== "function") {
    menu.resume = null;
    return;
  }
  cx.spawn(async (spawnCx) => {
    let resume = null;
    try {
      resume = await controller.resolveSessionResume(target, snapshot());
    } catch {
      resume = null;
    }
    if (isClosed()) return;
    menu.resume = resume;
    spawnCx.notify();
  });
}

// Destructive rows (Close) follow the Archive Workspace convention: foreground label, muted
// icon. Attention tokens stay reserved for live agent status (CONTRIBUTING.md §4.3).
function menuRow(t, { id, icon = null, label, hint = "", trailing = null, disabled = false, onClick }) {
  return h_flex()
    .id(id)
    .h(L.ROW_HEIGHT)
    .px(SPACE.s4)
    .gap(SPACE.s4)
    .flex_none()
    .rounded(RADIUS.md)
    .items_center()
    .text_size(TYPE.md)
    .text_color(disabled ? t.dim : t.foreground)
    .on_mouse_down("left", stop)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick))
    .child(icon ? svg(icon).size(13).flex_none().text_color(disabled ? t.dim : t.muted) : div().size(13).flex_none())
    .child(div().flex_1().min_w(0).truncate().child(label))
    .when(Boolean(hint), (el) => el.child(div().flex_none().text_size(TYPE.xs).text_color(t.dim).child(hint)))
    .when(Boolean(trailing), (el) => el.child(svg(trailing).size(12).flex_none().text_color(t.dim)));
}

function separator(t, i) {
  return div()
    .id(`arbor-session-menu-sep-${i}`)
    .h(L.SEPARATOR_HEIGHT)
    .flex_none()
    .flex()
    .items_center()
    .px(SPACE.s2)
    .child(div().h(1).w_full().bg(t.border));
}

// Restart shows its progress and outcome in place of its label; "…" while the lookup runs.
function restartLabel(tr, menu) {
  if (menu.restart === "running") return tr("menu.session.restarting");
  if (menu.restart === "unresolved") return tr("menu.session.restartUnresolved");
  if (menu.restart === "timeout") return tr("menu.session.restartTimeout");
  if (menu.restart === "failed") return tr("menu.session.restartFailed");
  return tr("menu.session.restart");
}

export function renderSessionMenu({ overlayProps, overlayState, theme: t, controller, snapshot, readSnapshot, close }) {
  const locale = controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const target = overlayProps?.sessionTarget ?? null;
  const isSplit = isSplitPaneKind(target?.kind);
  const height = sessionMenuHeight(target ?? {});
  const menu = (overlayState.sessionMenu ??= { page: "main" });
  const renaming = isEditing(menu, "session-menu");
  const resumable = Boolean(menu.resume?.resumable);

  const build = {
    peek: () =>
      menuRow(t, {
        id: "arbor-session-menu-peek",
        icon: "mods/arbor-sidebar/peek.svg",
        label: tr("menu.session.peek"),
        onClick: () => {
          close();
          controller.peekSession?.(target, readSnapshot?.() ?? snapshot);
        },
      }),
    copy: () =>
      menuRow(t, {
        id: "arbor-session-menu-copy",
        icon: "mods/arbor-sidebar/copy.svg",
        label: tr("menu.session.copy"),
        trailing: "mods/workspace-chrome/chevron-right.svg",
        onClick: (_e, cx) => {
          menu.page = "copy";
          cx.notify();
        },
      }),
    rename: () =>
      menuRow(t, {
        id: "arbor-session-menu-rename",
        icon: "mods/workspace-chrome/square-pen.svg",
        label: tr("menu.session.renameAction"),
        hint: target?.origin === "rail" ? "" : tr("menu.session.renameHint"),
        onClick: (_e, cx) =>
          beginInlineRename(menu, cx, {
            key: "session-menu",
            title: target?.title ?? "",
            locale,
            onCommit: commitSessionRename({ controller, snapshot: () => snapshot }, target, { onSettled: close }),
            onCancel: () => close(),
          }),
      }),
    "split-right": () =>
      menuRow(t, {
        id: "arbor-session-menu-split-right",
        icon: "mods/pane/split-right.svg",
        label: tr("menu.session.splitRight"),
        onClick: () => {
          controller.splitSession?.(target, "right", snapshot);
          close();
        },
      }),
    "split-down": () =>
      menuRow(t, {
        id: "arbor-session-menu-split-down",
        icon: "mods/pane/split-down.svg",
        label: tr("menu.session.splitDown"),
        onClick: () => {
          controller.splitSession?.(target, "down", snapshot);
          close();
        },
      }),
    "mark-read": () =>
      menuRow(t, {
        id: "arbor-session-menu-mark-read",
        icon: "mods/workspace-chrome/check.svg",
        label: tr("menu.session.markRead"),
        disabled: !controller.isSessionUnread?.(target),
        onClick: () => {
          controller.markSessionRead?.(target);
          close();
        },
      }),
    restart: () =>
      menuRow(t, {
        id: "arbor-session-menu-restart",
        icon: "mods/arbor-sidebar/rotate-ccw.svg",
        label: restartLabel(tr, menu),
        hint: menu.resume === undefined ? "…" : "",
        disabled: !resumable || menu.restart === "running",
        onClick: (_e, cx) => {
          menu.restart = "running";
          cx.notify();
          cx.spawn(async (spawnCx) => {
            let result = "failed";
            try {
              result = await controller.restartSessionAgent(target, {
                snapshot: readSnapshot?.() ?? snapshot,
                readSnapshot,
                sleep: (ms) => spawnCx.sleep(ms),
                resume: menu.resume,
              });
            } catch {}
            if (result === "restarted") return close();
            menu.restart = result;
            spawnCx.notify();
          });
        },
      }),
    pin: () => {
      const pinned = Boolean(controller.pins?.has("session", target?.tabId ?? target?.key));
      return menuRow(t, {
        id: "arbor-session-menu-pin",
        icon: pinned ? "mods/workspace-chrome/pin-off.svg" : "mods/workspace-chrome/pin.svg",
        label: pinned ? tr("menu.session.unpin") : tr("menu.session.pin"),
        onClick: () => {
          controller.pins?.apply({ type: "toggle", item: { ...target, kind: "session" } });
          close();
        },
      });
    },
    close: () =>
      menuRow(t, {
        id: "arbor-session-menu-close",
        icon: "mods/pane/close.svg",
        label: isSplit ? tr("menu.session.closePane") : tr("menu.session.closeSession"),
        onClick: () => {
          if (isSplit) (controller.closeSplitPane ?? controller.closeSplitAgent)?.(target);
          else controller.closeSession?.(target);
          close();
        },
      }),
  };

  // Focus Dock rows: Pin, Close… / Dismiss…, End session.
  const dock = target?.dock ?? {};
  const tabId = target?.tabId ?? target?.key ?? null;
  // Hand the command back to arbor-dock through shared state (core/dock-menu.js).
  const sendDock = (action, payload) => herdr.setShared?.(DOCK_COMMAND_KEY, makeDockCommand(action, payload));
  const dockClose = (row, icon = null) => () => {
    const ids = dockCloseTabIds(row, tabId, dock);
    return menuRow(t, {
      id: `arbor-session-menu-${row}`,
      icon,
      label: tr(dockCloseLabelKey(row, dock.mode)),
      disabled: ids.length === 0,
      onClick: () => {
        sendDock("close", { tabIds: ids });
        close();
      },
    });
  };
  build["dock-pin"] = () => {
    const pinned = controller.pins ? controller.pins.has("session", tabId) : dock.zone === "pinned";
    return menuRow(t, {
      id: "arbor-session-menu-dock-pin",
      icon: pinned ? "mods/workspace-chrome/pin-off.svg" : "mods/workspace-chrome/pin.svg",
      label: pinned ? tr("menu.session.unpin") : tr("menu.session.pin"),
      onClick: () => {
        sendDock("toggle-pin", { tabId, pin: target });
        close();
      },
    });
  };
  build["dock-close"] = dockClose("dock-close", "mods/workspace-chrome/x.svg");
  build["dock-close-others"] = dockClose("dock-close-others");
  build["dock-close-right"] = dockClose("dock-close-right");
  build["dock-close-all"] = dockClose("dock-close-all");
  build["end-session"] = () =>
    menuRow(t, {
      id: "arbor-session-menu-end-session",
      icon: "mods/pane/close.svg",
      label: tr("menu.session.closeSession"),
      onClick: () => {
        sendDock("end-session", { tabId });
        close();
      },
    });

  const copyRow = (id, icon, label, disabled = false, hint = "") =>
    menuRow(t, {
      id: `arbor-session-menu-${id}`,
      icon,
      label,
      hint,
      disabled,
      onClick: (_e, cx) => {
        const text = sessionCopyText(id, target ?? {}, menu.resume);
        if (text) cx.write_to_clipboard(text);
        close();
      },
    });
  const copyBuild = {
    back: () =>
      menuRow(t, {
        id: "arbor-session-menu-back",
        icon: "mods/workspace-chrome/chevron-left.svg",
        label: tr("menu.session.copy"),
        onClick: (_e, cx) => {
          menu.page = "main";
          cx.notify();
        },
      }),
    "copy-path": () =>
      copyRow("copy-path", "mods/workspace-chrome/folder.svg", tr("menu.session.copyPath"), !sessionCopyText("copy-path", target ?? {})),
    "copy-resume": () =>
      copyRow(
        "copy-resume",
        "mods/workspace-chrome/terminal.svg",
        tr("menu.session.copyResume"),
        !resumable,
        menu.resume === undefined ? "…" : "",
      ),
    "copy-title": () =>
      copyRow("copy-title", "mods/workspace-chrome/file-text.svg", tr("menu.session.copyTitle"), !sessionCopyText("copy-title", target ?? {})),
  };

  let rows;
  if (renaming) {
    rows = [
      h_flex()
        .h(L.ROW_HEIGHT)
        .px(SPACE.s4)
        .flex_none()
        .items_center()
        .text_size(TYPE.xs)
        .font_semibold()
        .text_color(t.dim)
        .child(isSplit ? tr("menu.session.renameSplitTitle") : tr("menu.session.renameTitle")),
      h_flex()
        .h(L.ROW_HEIGHT)
        .px(SPACE.s2)
        .flex_none()
        .items_center()
        .child(renderInlineRenameInput(t, menu, { height: 24 })),
    ];
  } else if (menu.page === "copy") {
    rows = SESSION_COPY_ROWS.map((id) => copyBuild[id]());
  } else {
    rows = sessionMenuRows(target ?? {}).map((id, i) => (id === SEPARATOR ? separator(t, i) : build[id]()));
  }

  return v_flex()
    .id("arbor-session-menu")
    .w_full()
    .min_h(0)
    .h(height)
    .p(L.PADDING)
    .gap(L.ROW_GAP)
    .bg(t.popover)
    .when(Boolean(overlayState?.focusHandle), (el) => el.track_focus(overlayState.focusHandle))
    .on_key_down((e, kCx) => {
      if (e.key === "escape") {
        kCx.stop_propagation();
        close();
      }
    })
    .children(rows);
}
