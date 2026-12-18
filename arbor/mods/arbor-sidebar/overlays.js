// Custom Arbor Sidebar overlays (`props().overlayMode`):
// - "quick-launch": compact folder-targeted `+` launch popup (workspace-menu-view.js)
// - "workspace-menu": right-click / dormant popup menu (workspace-menu-view.js)
// - "archive-confirm": anchored confirmation popup before archiving a Workspace with active agents (archive-confirm-popup.js)
// - "session-menu": right-click Session / Split Pane popup (Peek, Copy, split, Restart, Pin, Close) — session-menu-view.js
// - "switcher": Quick Switcher / Folder Navigator dialog (switcher-dialog.js)
// - "settings": Arbor Settings dialog (settings-dialog.js)

import { div, image, svg } from "gpui-kit";
import { ACCENT_SWATCH_RADIUS, resolveAccentHex } from "./core/accent.js";
import { buildSwitcherOverlaySpec } from "./core/navigator-model.js";
import { openSettingsOverlay } from "./core/settings-extensions.js";
import { renderArchiveConfirmPopup } from "./archive-confirm-popup.js";
import { renderSettingsDialog } from "./settings-dialog.js";
import { renderSessionMenu } from "./session-menu-view.js";
import { renderSwitcherDialog } from "./switcher-dialog.js";
import { renderQuickLaunchMenu, renderWorkspaceMenu } from "./workspace-menu-view.js";

export function accentSwatch(t, accentKey, { dormant = false, size = 8 } = {}) {
  return div()
    .size(size)
    .rounded(ACCENT_SWATCH_RADIUS)
    .flex_none()
    .bg(resolveAccentHex(accentKey, t))
    .when(Boolean(dormant), (el) => el.opacity(0.45));
}

export function programIcon(program, size, color) {
  if (program?.icon) {
    return program.tint
      ? svg(program.icon).size(size).flex_none().text_color(color)
      : image(program.icon).w(size).h(size).flex_none();
  }
  return svg("mods/workspace-chrome/terminal.svg").size(size).flex_none().text_color(color);
}

export function historyProgramIcon(entry, knownAgents, size, color) {
  const matched = Array.isArray(knownAgents)
    ? knownAgents.find((a) => String(a?.key ?? "").toLowerCase() === String(entry?.program ?? "").toLowerCase())
    : null;
  if (matched?.icon) {
    return programIcon(matched, size, color);
  }
  if (entry?.program === "claude") {
    return svg("icons/claude.svg").size(size).flex_none().text_color(color);
  }
  if (entry?.program === "codex") {
    return svg("icons/codex.svg").size(size).flex_none().text_color(color);
  }
  if (entry?.program === "antigravity") {
    return image("icons/antigravity.svg").w(size).h(size).flex_none();
  }
  return svg("mods/workspace-chrome/terminal.svg").size(size).flex_none().text_color(color);
}

export function openQuickLaunchOverlay(herdr, target, at = null) {
  if (!target?.folder || !herdr?.openOverlay) return null;
  return herdr.openOverlay({
    mod: "arbor-sidebar",
    kind: "popup",
    width: 248,
    height: 360,
    ...(at ? { at } : {}),
    props: {
      overlayMode: "quick-launch",
      targetKind: target.kind ?? "workspace",
      workspaceKey: target.workspaceKey ?? null,
      workspaceName: target.name ?? "",
      folder: target.folder,
      machine: target.machine ?? null,
      branch: target.branch ?? null,
      spaceId: target.spaceId ?? null,
    },
  });
}

export function openWorkspaceMenuOverlay(herdr, workspace, at = null) {
  if (!workspace?.key || !herdr?.openOverlay) return null;
  const spaceIds = Array.isArray(workspace.spaceIds)
    ? workspace.spaceIds.filter(Boolean)
    : workspace.primarySpaceId
      ? [workspace.primarySpaceId]
      : [];
  return herdr.openOverlay({
    mod: "arbor-sidebar",
    kind: "popup",
    width: 276,
    height: 440,
    ...(at ? { at } : {}),
    props: {
      overlayMode: "workspace-menu",
      workspaceKey: workspace.key,
      workspaceName: workspace.name,
      displayPath: workspace.displayPath ?? workspace.folder,
      folder: workspace.folder,
      machine: workspace.machine ?? null,
      spaceId: workspace.primarySpaceId ?? null,
      spaceIds,
      dormant: Boolean(workspace.dormant || workspace.lifecycle === "dormant"),
      // Set when the menu is for one Branch Group (worktree checkout): `{ key, branch }`.
      branchGroup: workspace.branchGroup ?? null,
    },
  });
}

export function openArborSettingsOverlay(herdr, options = {}) {
  return openSettingsOverlay(herdr, options);
}

export function createSidebarHost(herdr, fs, onDirty) {
  return {
    appHome: () => herdr.appHome?.() ?? "",
    home: () => herdr.home?.() ?? "",
    mkdir: (dir, opts) => fs.mkdir(dir, opts),
    readdir: (dir, opts) => fs.readdir(dir, opts),
    readTextFile: (path, opts) => herdr.readTextFile(path, opts),
    writeTextFile: (path, text, expected) => herdr.writeTextFile(path, text, expected),
    writeFile: (path, text) => fs.writeFile(path, text),
    onDirty,
    spaces: () => herdr.spaces?.() ?? [],
    panes: () => herdr.panes?.() ?? [],
    focused: () => herdr.focused?.() ?? null,
    settings: () => herdr.settings?.() ?? {},
    window: () => herdr.window?.() ?? null,
    ...(typeof herdr.terminalRows === "function"
      ? { terminalRows: (terminal, from, count) => herdr.terminalRows(terminal, from, count) }
      : {}),
    run: (cmd, args) => herdr.run(cmd, args),
    layout: () => herdr.layout?.(),
    openOverlay: (spec) => herdr.openOverlay(spec),
    knownAgents: (opts) => herdr.knownAgents(opts),
    setAgentOrder: (ids) => herdr.setAgentOrder(ids),
    shared: (key) => herdr.shared(key),
    setShared: (key, val) => herdr.setShared(key, val),
    pickFolder: (opts) => herdr.pickFolder(opts),
    exec: (cmd, args, opts) => herdr.exec(cmd, args, opts),
    hc: (args) => herdr.hc(args),
    watchFolder: (path) => herdr.watchFolder(path),
    readStorage: (key) => {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : undefined;
      } catch {
        return undefined;
      }
    },
    writeStorage: (key, val) => {
      try {
        localStorage.setItem(key, JSON.stringify(val));
      } catch {}
    },
  };
}

/**
 * `discoverExtensions` lists the installed Settings Extensions, so the legacy `settings-canopy` /
 * `settings-bars` commands open the Bars & Detectors extension tab directly (ADR 0019).
 */
export function startSidebarCommandLoop(herdr, cx, isClosed, { discoverExtensions = null } = {}) {
  if (typeof herdr?.nextCommand !== "function") return;
  const openCanopyComposer = async () => {
    let extensions = [];
    try {
      extensions = (await discoverExtensions?.()) ?? [];
    } catch {}
    if (!isClosed()) openArborSettingsOverlay(herdr, { settingsTab: "canopy", extensions });
  };
  cx.spawn(async () => {
    while (!isClosed()) {
      let cmd = null;
      try {
        cmd = await herdr.nextCommand();
      } catch {
        break;
      }
      if (isClosed() || !cmd) break;
      const name = typeof cmd === "string" ? cmd : cmd?.command ?? cmd?.name ?? "";
      if (name === "settings") openArborSettingsOverlay(herdr, { settingsTab: "general" });
      else if (name === "settings-canopy" || name === "settings-bars") await openCanopyComposer();
      else if (name === "settings-shortcuts") openArborSettingsOverlay(herdr, { settingsTab: "shortcuts" });
      else if (name === "switcher" || name === "navigator") herdr.openOverlay(buildSwitcherOverlaySpec({ mode: name }));
    }
  });
}

export function renderArborOverlay(opts) {
  const {
    mode,
    overlayProps,
    overlayState,
    theme,
    controller,
    snapshot,
    readSnapshot,
    close,
    openArchiveConfirm,
    openSettingsTab,
  } = opts;
  if (mode === "quick-launch") return renderQuickLaunchMenu({ overlayProps, overlayState, theme, controller, snapshot, close });
  if (mode === "workspace-menu") return renderWorkspaceMenu({ overlayProps, overlayState, theme, controller, snapshot, close, openArchiveConfirm });
  if (mode === "archive-confirm") return renderArchiveConfirmPopup({ overlayProps, overlayState, theme, controller, snapshot, close });
  if (mode === "settings") {
    return renderSettingsDialog({ overlayProps, overlayState, theme, controller, snapshot, close, openSettingsTab });
  }
  if (mode === "session-menu") return renderSessionMenu({ overlayProps, overlayState, theme, controller, snapshot, readSnapshot, close });
  if (mode === "switcher") return renderSwitcherDialog({ overlayState, theme, controller, close });
  return div().size_full().bg(theme.popover);
}
