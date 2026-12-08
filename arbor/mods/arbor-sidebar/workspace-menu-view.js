// Arbor Sidebar sub-view: Quick Launch (`+`) popup and Workspace context menu popup.
// Extracted from overlays.js to keep every GPUI view module comfortably within the 800-line cap.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  ACCENT_PALETTE,
  ACCENT_PALETTE_KEYS,
  resolveAccentHex,
  resolveWorkspaceAccentKey,
} from "./core/accent.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { abbreviateHome } from "./core/path-tree.js";
import {
  estimateQuickLaunchHeight,
  estimateWorkspaceMenuHeight,
} from "./core/quick-launch.js";
import { accentSwatch, historyProgramIcon, programIcon } from "./overlays.js";
import { renderHistoryRows } from "./session-rename-view.js";
import { flushAndClose, flushAsync } from "./settings-canopy.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();

const ACCENT_LABEL_KEYS = Object.freeze({
  indigo: "sidebar.accent.indigo",
  teal: "sidebar.accent.teal",
  violet: "sidebar.accent.violet",
  amber: "sidebar.accent.amber",
  sky: "sidebar.accent.sky",
  coral: "sidebar.accent.coral",
  emerald: "sidebar.accent.emerald",
  rose: "sidebar.accent.rose",
});

function renderPopupShell({ id, bodyId, theme: t, height, overlayState, onKeyDown, header, buildBody }) {
  const body = v_flex()
    .id(bodyId)
    .flex_1()
    .min_h(0)
    .p(SPACE.s3)
    .gap(SPACE.s1)
    .overflow_y_scrollbar()
    .when(Boolean(overlayState?.scrollHandle), (el) =>
      el.track_scroll(overlayState.scrollHandle),
    );
  return v_flex()
    .id(id)
    .w_full()
    .min_h(0)
    .h(height)
    .bg(t.popover)
    .when(Boolean(overlayState?.focusHandle), (el) => el.track_focus(overlayState.focusHandle))
    .on_key_down(onKeyDown)
    .child(header)
    .child(buildBody(body));
}

export function renderQuickLaunchMenu({ overlayProps, overlayState, theme: t, controller, snapshot, close }) {
  const locale = controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const target = {
    kind: overlayProps?.targetKind ?? "workspace",
    workspaceKey: overlayProps?.workspaceKey ?? null,
    name: overlayProps?.workspaceName ?? tr("sidebar.workspace.defaultName"),
    folder: overlayProps?.folder ?? "",
    machine: overlayProps?.machine ?? null,
    branch: overlayProps?.branch ?? null,
    spaceId: overlayProps?.spaceId ?? null,
  };
  const agents = overlayState?.agents ?? controller.getKnownAgents(target.machine);
  const menu = controller.getQuickLaunchMenu(target, agents);
  const agentItems = menu.items.filter((i) => i.kind === "agent");
  const terminalItem = menu.items.find((i) => i.kind === "terminal");
  const worktreeItem = menu.items.find((i) => i.kind === "worktree");

  const runMenuItem = (item, clickCx) => {
    if (!item) return;
    if (item.kind === "agent") {
      controller.launchInTarget({ target, mode: "agent", agent: item.agent, snapshot });
      flushAndClose(controller, clickCx, close);
      return;
    }
    if (item.kind === "terminal") {
      controller.launchInTarget({ target, mode: "terminal", snapshot });
      flushAndClose(controller, clickCx, close);
      return;
    }
    if (item.kind === "worktree") {
      close();
      controller.openWorktreeDialog(target, snapshot);
    }
  };

  const row = (id, iconEl, label, hint, onClick) =>
    h_flex()
      .id(id)
      .h(30)
      .px(SPACE.s4)
      .gap(SPACE.s4)
      .flex_none()
      .rounded(RADIUS.md)
      .items_center()
      .cursor_pointer()
      .text_size(TYPE.md)
      .text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", stop)
      .on_click(onClick)
      .child(iconEl)
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(hint), (el) =>
        el.child(div().flex_none().text_size(TYPE.xs).text_color(t.dim).child(hint)),
      );

  const displayFolder = target.machine
    ? target.folder
    : abbreviateHome(target.folder, snapshot?.home);
  const header = v_flex()
    .id("arbor-quick-launch-header")
    .px(SPACE.s6)
    .pt(SPACE.s4)
    .pb(SPACE.s3)
    .gap(SPACE.s1)
    .flex_none()
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .gap(SPACE.s3)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(TYPE.md)
            .font_medium()
            .text_color(t.foreground)
            .child(target.branch ? `${target.name} · ${target.branch}` : target.name),
        ),
    )
    .child(
      div()
        .text_size(TYPE.xs)
        .text_color(t.dim)
        .truncate()
        .child(target.machine ? `${target.machine} · ${displayFolder}` : displayFolder),
    );

  const popupHeight = estimateQuickLaunchHeight({
    agentCount: agentItems.length,
    agentsLoading: Boolean(overlayState?.agentsLoading),
    hasTerminal: Boolean(terminalItem),
    hasWorktree: Boolean(worktreeItem),
  });

  return renderPopupShell({
    id: "arbor-quick-launch-menu",
    bodyId: "arbor-quick-launch-body",
    theme: t,
    height: popupHeight,
    overlayState,
    onKeyDown: (e, keyCx) => {
      if (e.key === "escape") {
        keyCx.stop_propagation();
        close();
        return;
      }
      if (e.modifiers?.control || e.modifiers?.platform || e.modifiers?.alt) return;
      if (e.key === "enter") {
        const def = menu.items.find((i) => i.enterDefault);
        if (def) {
          keyCx.stop_propagation();
          runMenuItem(def, keyCx);
        }
        return;
      }
      if (/^[1-9]$/.test(e.key)) {
        const match = agentItems.find((i) => i.shortcut === e.key);
        if (match) {
          keyCx.stop_propagation();
          runMenuItem(match, keyCx);
        }
      }
    },
    header,
    buildBody: (body) =>
      body
        .children(
          agentItems.map((item) =>
            row(
              `arbor-ql-agent-${item.key}`,
              programIcon(item.agent, 14, t.foreground),
              item.label,
              item.enterDefault ? `${item.shortcut} · ↵` : item.shortcut,
              (_e, clickCx) => runMenuItem(item, clickCx),
            ),
          ),
        )
        .when(agentItems.length === 0 && Boolean(overlayState?.agentsLoading), (el) =>
          el.child(
            div()
              .px(SPACE.s4)
              .py(SPACE.s3)
              .flex_none()
              .text_size(TYPE.sm)
              .text_color(t.dim)
              .child(tr("menu.quickLaunch.checkingAgents")),
          ),
        )
        .child(div().h(1).flex_none().mx(SPACE.s2).my(SPACE.s2).bg(t.border))
        .when(Boolean(terminalItem), (el) =>
          el.child(
            row(
              "arbor-ql-terminal",
              svg("mods/workspace-chrome/terminal.svg").size(13).flex_none().text_color(t.muted),
              terminalItem.label,
              terminalItem.enterDefault ? "↵" : "",
              (_e, clickCx) => runMenuItem(terminalItem, clickCx),
            ),
          ),
        )
        .when(Boolean(worktreeItem), (el) =>
          el.child(
            row(
              "arbor-ql-worktree",
              svg("mods/workspace-chrome/git-branch.svg").size(13).flex_none().text_color(t.muted),
              worktreeItem.label,
              "",
              (_e, clickCx) => runMenuItem(worktreeItem, clickCx),
            ),
          ),
        ),
  });
}

export function renderWorkspaceMenu({
  overlayProps,
  overlayState,
  theme: t,
  controller,
  snapshot,
  close,
  openArchiveConfirm,
}) {
  const locale = controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const {
    workspaceKey,
    workspaceName = tr("sidebar.workspace.defaultName"),
    displayPath = "",
    folder = "",
    machine = null,
    spaceId = null,
    spaceIds = null,
    dormant = false,
    branchGroup = null,
  } = overlayProps ?? {};

  // A Branch Group menu is the Workspace menu aimed at one worktree folder; its Pin entry pins the
  // Branch Group instead of the Workspace (ADR 0009).
  const target = {
    kind: branchGroup ? "branch-group" : "workspace",
    workspaceKey,
    name: workspaceName,
    folder,
    machine,
    spaceId,
    ...(branchGroup ? { key: branchGroup.key, branch: branchGroup.branch ?? null } : {}),
  };
  const agents = overlayState?.agents ?? controller.getKnownAgents(machine);
  const quickMenu = controller.getQuickLaunchMenu(target, agents);
  const primaryAgent = quickMenu.primaryAgent;
  const now = snapshot?.now ?? Date.now();
  const recentSessions =
    overlayState?.recentSessions ?? controller.getRecentSessions(workspaceKey, now, snapshot);

  const menuItem = (id, iconEl, label, rightHint, onClick) =>
    h_flex()
      .id(id)
      .h(30)
      .px(SPACE.s4)
      .gap(SPACE.s4)
      .flex_none()
      .rounded(RADIUS.md)
      .items_center()
      .cursor_pointer()
      .text_size(TYPE.md)
      .text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", stop)
      .on_click(onClick)
      .child(iconEl)
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(rightHint), (el) =>
        el.child(div().flex_none().text_size(TYPE.xs).text_color(t.dim).child(rightHint)),
      );

  const workspaceObj = {
    key: workspaceKey,
    name: workspaceName,
    folder,
    machine,
    primarySpaceId: spaceId,
  };

  const isPinned = branchGroup
    ? Boolean(controller.pins?.has("branch-group", branchGroup.key))
    : Boolean(controller.pins?.has("workspace", workspaceKey));
  const pinLabel = branchGroup
    ? isPinned
      ? tr("menu.branchGroup.unpin")
      : tr("menu.branchGroup.pin")
    : isPinned
      ? tr("menu.workspace.unpin")
      : tr("menu.workspace.pin");
  const wsAccent = controller.getWorkspaceAccent?.(workspaceKey) ?? null;
  const currentAccentColor = wsAccent?.color ?? null;
  const effectiveAccentKey = wsAccent?.accentKey ?? resolveWorkspaceAccentKey(workspaceKey, null);

  const header = h_flex()
    .id("arbor-workspace-menu-header")
    .px(SPACE.s6)
    .pt(SPACE.s4)
    .pb(SPACE.s3)
    .gap(SPACE.s4)
    .flex_none()
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .child(accentSwatch(t, effectiveAccentKey, { dormant: Boolean(dormant), size: 8 }))
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(SPACE.s1)
        .child(
          div()
            .text_size(TYPE.md)
            .font_medium()
            .text_color(t.foreground)
            .truncate()
            .child(workspaceName),
        )
        .when(Boolean(displayPath), (el) =>
          el.child(
            div()
              .text_size(TYPE.xs)
              .text_color(t.dim)
              .truncate()
              .child(machine ? `${machine} · ${displayPath}` : displayPath),
          ),
        ),
    );

  const popupHeight = estimateWorkspaceMenuHeight({
    dormant: Boolean(dormant),
    hasFolder: Boolean(folder),
    hasPrimaryAgent: Boolean(primaryAgent),
    recentSessionCount: recentSessions.length,
  });

  return renderPopupShell({
    id: "arbor-workspace-menu",
    bodyId: "arbor-workspace-menu-body",
    theme: t,
    height: popupHeight,
    overlayState,
    onKeyDown: (e, keyCx) => {
      if (e.key === "escape") {
        keyCx.stop_propagation();
        close();
      }
    },
    header,
    buildBody: (body) =>
      body
        .when(Boolean(dormant && folder), (el) =>
          el
            .when(Boolean(primaryAgent), (sub) =>
              sub.child(
                menuItem(
                  "arbor-menu-launch-primary",
                  programIcon(primaryAgent, 14, t.foreground),
                  tr("menu.workspace.startAgent", { agent: primaryAgent.name }),
                  "",
                  (_e, clickCx) => {
                    controller.launchInTarget({ target, mode: "agent", agent: primaryAgent, snapshot });
                    flushAndClose(controller, clickCx, close);
                  },
                ),
              ),
            )
            .child(
              menuItem(
                "arbor-menu-open-ws",
                svg("mods/workspace-chrome/terminal.svg").size(13).flex_none().text_color(t.muted),
                tr("menu.workspace.openTerminal"),
                "",
                (_e, clickCx) => {
                  controller.launchInTarget({ target, mode: "terminal", snapshot });
                  flushAndClose(controller, clickCx, close);
                },
              ),
            )
            .child(div().h(1).flex_none().mx(SPACE.s2).my(SPACE.s2).bg(t.border)),
        )
        .child(
          h_flex()
            .px(SPACE.s4)
            .pt(SPACE.s1)
            .pb(SPACE.s1)
            .flex_none()
            .items_center()
            .justify_between()
            .child(
              div()
                .text_size(TYPE.xs)
                .font_semibold()
                .text_color(t.dim)
                .child(tr("history.section.recentSessions")),
            )
            .when(Boolean(overlayState?.historyLoading), (el) =>
              el.child(div().text_size(TYPE.xs).text_color(t.dim).child(tr("history.status.scanning"))),
            ),
        )
        .when(recentSessions.length === 0 && !overlayState?.historyLoading, (el) =>
          el.child(
            div()
              .px(SPACE.s4)
              .py(SPACE.s3)
              .flex_none()
              .text_size(TYPE.sm)
              .text_color(t.dim)
              .child(tr("history.empty")),
          ),
        )
        .when(recentSessions.length > 0, (el) =>
          el.child(
            v_flex()
              .id("arbor-recent-sessions-list")
              .flex_none()
              .gap(SPACE.s1)
              .children(
                renderHistoryRows({
                  theme: t,
                  entries: recentSessions,
                  now,
                  overlayState,
                  controller,
                  workspace: workspaceObj,
                  locale,
                  historyIcon: (entry, size, color) => historyProgramIcon(entry, agents, size, color),
                  onResume: (entry, clickCx) =>
                    clickCx.spawn(async () => {
                      try {
                        await controller.resumeHistorySessionAsync({
                          workspace: workspaceObj,
                          entry,
                          snapshot,
                          agents,
                          home: snapshot?.home ?? "",
                        });
                        await controller.flushPersistence?.();
                      } catch {
                        // Close overlay even if persistence is temporarily unavailable
                      } finally {
                        close();
                      }
                    }),
                }),
              ),
          ),
        )
        .child(div().h(1).flex_none().mx(SPACE.s2).my(SPACE.s2).bg(t.border))
        .child(
          v_flex()
            .px(SPACE.s4)
            .py(SPACE.s2)
            .gap(SPACE.s3)
            .flex_none()
            .child(
              div()
                .text_size(TYPE.xs)
                .font_semibold()
                .text_color(t.dim)
                .child(tr("menu.workspace.accentColor")),
            )
            .child(
              h_flex()
                .flex_wrap()
                .gap_x(SPACE.s2)
                .gap_y(SPACE.s2)
                .items_center()
                .child(
                  div()
                    .id("arbor-ws-color-auto")
                    .h(20)
                    .px(SPACE.s3)
                    .rounded(RADIUS.sm)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .text_size(TYPE.xs)
                    .border(1)
                    .border_color(currentAccentColor === null ? t.accent : t.border)
                    .bg(currentAccentColor === null ? t.selected : t.raised)
                    .text_color(currentAccentColor === null ? t.foreground : t.muted)
                    .when(currentAccentColor === null, (el) => el.font_medium())
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .tooltip(tr("menu.workspace.accentAutoTooltip"))
                    .on_mouse_down("left", stop)
                    .on_click((_e, clickCx) => {
                      controller.setWorkspaceColor?.(workspaceKey, null);
                      flushAsync(controller, clickCx);
                      clickCx.notify();
                    })
                    .child(tr("common.action.auto")),
                )
                .children(
                  ACCENT_PALETTE_KEYS.map((colorKey) => {
                    const selected = currentAccentColor === colorKey;
                    const swatchHex = resolveAccentHex(colorKey, t);
                    const labelKey = ACCENT_LABEL_KEYS[colorKey];
                    const tooltipText = labelKey ? tr(labelKey) : ACCENT_PALETTE[colorKey].label;
                    return div()
                      .id(`arbor-ws-color-${colorKey}`)
                      .size(18)
                      .rounded(RADIUS.sm)
                      .flex_none()
                      .flex()
                      .items_center()
                      .justify_center()
                      .cursor_pointer()
                      .when(selected, (el) => el.border(2).border_color(t.foreground))
                      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
                      .tooltip(tooltipText)
                      .on_mouse_down("left", stop)
                      .on_click((_e, clickCx) => {
                        controller.setWorkspaceColor?.(workspaceKey, colorKey);
                        flushAsync(controller, clickCx);
                        clickCx.notify();
                      })
                      .child(div().size(12).rounded(RADIUS.sm).bg(swatchHex));
                  }),
                ),
            ),
        )
        .child(div().h(1).flex_none().mx(SPACE.s2).my(SPACE.s2).bg(t.border))
        .when(Boolean(folder), (el) =>
          el.child(
            menuItem(
              "arbor-menu-new-worktree",
              svg("mods/workspace-chrome/git-branch.svg").size(13).flex_none().text_color(t.muted),
              tr("menu.quickLaunch.newWorktree"),
              "",
              () => {
                close();
                controller.openWorktreeDialog(target, snapshot);
              },
            ),
          ),
        )
        .child(
          menuItem(
            "arbor-menu-pin-ws",
            svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`)
              .size(13)
              .flex_none()
              .text_color(t.muted),
            pinLabel,
            "",
            (_e, clickCx) => {
              const item = branchGroup
                ? {
                  kind: "branch-group",
                  key: branchGroup.key,
                  workspaceKey,
                  folder,
                  branch: branchGroup.branch ?? null,
                  machine,
                }
                : { kind: "workspace", key: workspaceKey };
              controller.pins?.apply({ type: "toggle", item });
              flushAndClose(controller, clickCx, close);
            },
          ),
        )
        .child(
          menuItem(
            "arbor-menu-archive-ws",
            svg("mods/workspace-chrome/archive.svg").size(13).flex_none().text_color(t.muted),
            tr("menu.workspace.archive"),
            "",
            (_e, clickCx) => {
              const inspection = controller.inspectWorkspaceArchive?.(workspaceKey, snapshot, { spaceIds });
              if (inspection?.requiresConfirm && typeof openArchiveConfirm === "function") {
                close();
                openArchiveConfirm(inspection);
                return;
              }
              controller.archiveWorkspace(workspaceKey, snapshot, { spaceIds });
              flushAndClose(controller, clickCx, close);
            },
          ),
        ),
  });
}
