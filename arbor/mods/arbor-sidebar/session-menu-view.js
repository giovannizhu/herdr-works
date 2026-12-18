// Arbor Sidebar sub-view: the Session right-click menu ("session-menu" popup).
// Right-click a Session or Split Pane row (or a Narrow Rail puck) for:
//   Peek · Copy ▸ · Rename… | Split right · Split down | Mark as read · Restart agent ·
//   [Restart with account ▸] · Pin | Close
// Copy ▸ swaps the popup to its Copy page (Path, Resume command, Title) inside the same fixed
// height; its ‹ row goes back (Escape closes the popup: Herdr's popup layer takes it first).
// Restart with account ▸ (only with an account manager on the machine) swaps to the Accounts
// page; Restart agent lands there too when the session's own Account must be chosen.
// Rename… displays a muted "Double-click" hint on Sidebar rows (omitted on Narrow Rail pucks,
// which never rename on double-click). The popup height is explicit (Herdr popup layout rule).
// A Focus Dock Session pill opens this popup with `origin: "dock"` and the dock's rows
// (core/dock-menu.js); rows that change dock state go back as a shared dock command.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { isSplitPaneKind, SESSION_MENU_LAYOUT } from "./core/session-rename.js";
import * as herdr from "herdr";
import { DOCK_COMMAND_KEY, dockCloseLabelKey, dockCloseTabIds, makeDockCommand } from "./core/dock-menu.js";
import { accountMenuLabel, accountRefusalNote, offersAccountRestart } from "./core/account-restart.js";
import {
  SEPARATOR,
  SESSION_ACCOUNT_NOTE_HEIGHT,
  SESSION_COPY_ROWS,
  sessionAccountPageHeight,
  sessionCopyText,
  sessionMenuHeight,
  sessionMenuRows,
  sessionMenuShowsRenameHint,
  sessionMenuTarget,
} from "./core/session-menu.js";

export { sessionMenuTarget };
import { resolveTodoSessionKey } from "./core/session-todo.js";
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

export function openSessionMenuOverlay(herdr, session, at = null, extra = {}) {
  if (!session || !herdr?.openOverlay) return null;
  const target = sessionMenuTarget(session, extra);
  return herdr.openOverlay({
    mod: "arbor-sidebar",
    kind: "popup",
    width: L.WIDTH,
    // Room for Restart with account; the popup shrinks to the root's height without it.
    height: sessionMenuHeight(target, { accounts: offersAccountRestart(target) }),
    ...(at ? { at } : {}),
    props: { overlayMode: "session-menu", sessionTarget: target },
  });
}

/**
 * Overlay init: look up the agent's resume command once, for Copy ▸ Resume command and Restart,
 * and the machine's Accounts (core/account-restart.js), for Restart with account.
 */
export function initSessionMenuOverlay({ controller, overlayState, overlayProps, cx, snapshot, isClosed }) {
  const target = overlayProps?.sessionTarget ?? null;
  const menu = (overlayState.sessionMenu ??= {});
  menu.page = "main";
  menu.resume = undefined;
  menu.accounts = undefined;
  if (!target || typeof controller?.resolveSessionResume !== "function") {
    menu.resume = null;
    menu.accounts = null;
    return;
  }
  const lookup = (key, fn) =>
    cx.spawn(async (spawnCx) => {
      let value = null;
      try {
        value = typeof fn === "function" ? await fn(target, snapshot()) : null;
      } catch {
        value = null;
      }
      if (isClosed()) return;
      menu[key] = value ?? null;
      spawnCx.notify();
    });
  lookup("resume", controller.resolveSessionResume);
  lookup("accounts", controller.resolveSessionAccounts);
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
  if (menu.restart === "choose-account" || menu.restart === "refused") return tr("menu.session.restart");
  if (menu.restart === "running") return tr("menu.session.restarting");
  if (menu.restart === "unresolved") return tr("menu.session.restartUnresolved");
  if (menu.restart === "timeout") return tr("menu.session.restartTimeout");
  if (menu.restart === "failed") return tr("menu.session.restartFailed");
  return tr("menu.session.restart");
}

// The Accounts page: ‹ back, a note when the session's own Account must be chosen (or the last
// restart's outcome, or why the account manager refused it), then the machine's launchable
// Accounts by label, its own one checked.
function accountsPage({ t, tr, menu, controller, runRestart }) {
  const plan = controller.sessionRestartPlan?.(menu.resume, menu.accounts) ?? { mode: "plain" };
  const accounts = menu.accounts.accounts ?? [];
  const running = menu.restart === "running";
  const defaultLabel = tr("telemetry.account.default");
  const refused = menu.restart === "refused" && menu.refusal ? menu.refusal : null;
  const refusedAccount = refused ? accounts.find((a) => a.id === refused.accountId) : null;
  const outcome = refused
    ? accountRefusalNote(tr, { ...refused, accountLabel: accountMenuLabel(refusedAccount, defaultLabel) || refused.accountLabel })
    : ["unresolved", "timeout", "failed"].includes(menu.restart)
      ? restartLabel(tr, menu)
      : "";
  const reason =
    plan.mode !== "choose"
      ? ""
      : plan.reason === "missing"
        ? tr("accountRestart.note.missing", { account: plan.ownerId })
        : plan.reason === "unavailable"
          ? tr("accountRestart.note.unavailable", { account: plan.ownerLabel || plan.ownerId })
          : tr("accountRestart.note.unknown");
  const note = outcome || reason;
  const back = menuRow(t, {
    id: "arbor-session-menu-accounts-back",
    icon: "mods/workspace-chrome/chevron-left.svg",
    label: tr("menu.session.restartWithAccount"),
    onClick: (_e, cx) => {
      menu.page = "main";
      cx.notify();
    },
  });
  const list = v_flex()
    .id("arbor-session-menu-accounts")
    .flex_1()
    .min_h(0)
    .gap(L.ROW_GAP)
    .overflow_y_scrollbar()
    .children(
      accounts.map((a) =>
        menuRow(t, {
          id: `arbor-session-menu-account-${a.id}`,
          icon: a.id === plan.ownerId ? "mods/workspace-chrome/check.svg" : null,
          label: accountMenuLabel(a, defaultLabel),
          hint: running && menu.restartAccount === a.id ? "…" : "",
          disabled: running || !menu.resume?.resumable,
          onClick: (_e, cx) => runRestart(cx, a.id),
        }),
      ),
    );
  const rows = [back];
  if (note) {
    rows.push(
      div()
        .id("arbor-session-menu-accounts-note")
        .h(SESSION_ACCOUNT_NOTE_HEIGHT)
        .flex_none()
        .overflow_hidden()
        .px(SPACE.s4)
        .text_size(TYPE.xs)
        .text_color(t.muted)
        .child(note),
    );
  }
  rows.push(list);
  return { rows, count: accounts.length, note: Boolean(note) };
}

export function renderSessionMenu({ overlayProps, overlayState, theme: t, controller, snapshot, readSnapshot, close }) {
  const locale = controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const target = overlayProps?.sessionTarget ?? null;
  const isSplit = isSplitPaneKind(target?.kind);
  const menu = (overlayState.sessionMenu ??= { page: "main" });
  // A custom resume runner restarts as before, so it offers no Account to choose.
  const hasAccounts =
    Boolean(menu.accounts) &&
    offersAccountRestart(target ?? {}) &&
    controller.sessionRestartPlan?.(menu.resume, menu.accounts)?.mode !== "plain";
  const cap = sessionMenuHeight(target ?? {}, { accounts: offersAccountRestart(target ?? {}) });
  let height = sessionMenuHeight(target ?? {}, { accounts: hasAccounts });
  const renaming = isEditing(menu, "session-menu");
  const resumable = Boolean(menu.resume?.resumable);
  // Restart under `accountId` (null: the session's own Account); "choose-account" and
  // "refused" open the Accounts page instead (with why), having ended nothing.
  const runRestart = (cx, accountId = null) => {
    menu.restart = "running";
    menu.restartAccount = accountId;
    menu.refusal = null;
    cx.notify();
    cx.spawn(async (spawnCx) => {
      let result = "failed";
      const report = {};
      try {
        result = await controller.restartSessionAgent(target, {
          snapshot: readSnapshot?.() ?? snapshot,
          readSnapshot,
          sleep: (ms) => spawnCx.sleep(ms),
          resume: menu.resume,
          accounts: menu.accounts ?? null,
          report,
          ...(accountId ? { accountId } : {}),
        });
      } catch {}
      if (result === "restarted") return close();
      menu.restart = result;
      menu.refusal = report.refusal ?? null;
      if ((result === "choose-account" || result === "refused") && menu.accounts) menu.page = "accounts";
      spawnCx.notify();
    });
  };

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
        hint: sessionMenuShowsRenameHint(target) ? tr("menu.session.renameHint") : "",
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
    todo: () => {
      const inTodo = Boolean(controller.isInTodo?.(target));
      return menuRow(t, {
        id: "arbor-session-menu-todo",
        icon: inTodo ? "mods/workspace-chrome/minus.svg" : "mods/workspace-chrome/circle-check.svg",
        label: inTodo ? tr("menu.session.removeTodo") : tr("menu.session.addTodo"),
        disabled: !resolveTodoSessionKey(target),
        onClick: () => {
          controller.toggleTodo?.(target, readSnapshot?.() ?? snapshot);
          close();
        },
      });
    },
    restart: () =>
      menuRow(t, {
        id: "arbor-session-menu-restart",
        icon: "mods/arbor-sidebar/rotate-ccw.svg",
        label: restartLabel(tr, menu),
        hint: menu.resume === undefined || menu.accounts === undefined ? "…" : "",
        disabled: !resumable || menu.accounts === undefined || menu.restart === "running",
        onClick: (_e, cx) => runRestart(cx),
      }),
    "restart-account": () =>
      menuRow(t, {
        id: "arbor-session-menu-restart-account",
        icon: "mods/arbor-sidebar/rotate-ccw.svg",
        label: tr("menu.session.restartWithAccount"),
        trailing: "mods/workspace-chrome/chevron-right.svg",
        disabled: !resumable || menu.restart === "running",
        onClick: (_e, cx) => {
          menu.page = "accounts";
          cx.notify();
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
  } else if (menu.page === "accounts" && menu.accounts) {
    const page = accountsPage({ t, tr, menu, controller, runRestart });
    rows = page.rows;
    height = sessionAccountPageHeight({ count: page.count, note: page.note, cap });
  } else {
    rows = sessionMenuRows(target ?? {}, { accounts: hasAccounts }).map((id, i) => (id === SEPARATOR ? separator(t, i) : build[id]()));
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
