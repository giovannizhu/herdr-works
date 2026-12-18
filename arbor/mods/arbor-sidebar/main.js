// Arbor Sidebar: unified monochrome spatial directory tree with live Session switching.

import { View } from "gpui-kit";
import { v_flex, ScrollHandle } from "gpui-base";
import * as fs from "fs/promises";
import * as herdr from "herdr";
import { createConfirmGuard, viewGuardPorts } from "./core/confirm-guard.js";
import { createArborController } from "./core/controller.js";
import { createCanopyStore } from "./core/canopy-store.js";
import { DEFAULT_LOCALE } from "./core/i18n.js";
import {
  discoverSettingsExtensions,
  findSettingsExtension,
  normalizeSettingsExtensions,
  resolveSettingsTab,
} from "./core/settings-extensions.js";
import { acquireSystemChromeSync, resolveSystemChromeInput } from "./core/system-chrome.js";
import * as sidebarDrag from "./sidebar-drag.js";
import { renderSidebarFooter, renderSidebarHeader } from "./sidebar-widgets.js";
import {
  createSidebarHost,
  openArborSettingsOverlay,
  renderArborOverlay,
  startSidebarCommandLoop,
} from "./overlays.js";
import { openArchiveConfirmOverlay } from "./archive-confirm-popup.js";
import {
  createSessionRowState,
  renderSession as renderSessionRows,
  renderSidebarDetachDropBanner,
} from "./session-rows.js";
import { releaseInlineRename } from "./session-rename-view.js";
import { initSessionMenuOverlay } from "./session-menu-view.js";
import { createNarrowRailState, releaseNarrowRail, renderNarrowRail } from "./narrow-rail.js";
import { initSwitcherOverlay, releaseSwitcherOverlay } from "./switcher-dialog.js";
import { createRevealState, scheduleReveal, scrollRevealIntoView } from "./sidebar-reveal.js";
import { createInboxHoverState, renderSidebarInbox } from "./sidebar-inbox.js";
import { createTodoHoverState, renderSidebarTodo, renderSidebarTodoRemoveBanner } from "./sidebar-todo.js";
import { renderEmptyTree, renderMachineHeader, renderTreeNodes } from "./sidebar-tree.js";
import { SPACE, TYPE } from "./core/scale.js";
import { orderHoldActive } from "./core/order-hold.js";
import { SHARED_KEYS } from "./core/storage.js";

const CLOSE_FLUSH_BUDGET_MS = 200;
// Popup menus over the sidebar: while one is open the Session order stays held (order-hold.js).
const MENU_OVERLAY_MODES = new Set(["session-menu", "workspace-menu", "quick-launch"]);

export default class ArborSidebar extends View {
  init(initProps, cx) {
    const rawProps = herdr.props?.() ?? initProps ?? {};
    this.scroll = ScrollHandle.new();
    this.overlayScroll = ScrollHandle.new();
    this.remoteMachines = [];
    this.copiedLogin = null;
    this.closed = false;
    this.liveRuntimeStarted = false;
    this.windowVisible = true;
    this.persistenceDirty = false;
    this.flushScheduled = false;
    this.hoveredRowKey = null;
    this.pointerInSidebar = false;
    this.menuOverlayId = null;
    this.lastNarrow = false;
    this.lastRailWidth = 76;
    // Every Confirm Guard this view owns schedules its one reset through init's cx.
    const guardPorts = viewGuardPorts(cx);
    this.sessionRowState = createSessionRowState(guardPorts);
    this.inboxHoverState = createInboxHoverState();
    this.todoHoverState = createTodoHoverState();
    this.railState = createNarrowRailState();
    this.revealState = createRevealState();
    this.wsClickToken = 0;
    this.lastNotifiedMinute = Math.floor(Date.now() / 60000);
    this.overlayMode = rawProps?.overlayMode ?? null;
    const initialExtensions = normalizeSettingsExtensions(rawProps?.settingsExtensions);
    this.overlayState = {
      focusHandle: null,
      scrollHandle: this.overlayScroll,
      settingsTab: resolveSettingsTab(rawProps?.settingsTab, initialExtensions),
      settingsExtensions: initialExtensions,
      settingsChromeOnly: Boolean(rawProps?.chromeOnly),
      languageMenuOpen: Boolean(rawProps?.languageMenuOpen),
      settingsOpenedAt: Date.now(),
      systemNotifyTestPending: null,
      systemNotifyTestToken: 0,
      closed: false,
      agents: null,
      agentsLoading: false,
      recentSessions: null,
      historyLoading: false,
      forgetGuard: createConfirmGuard(guardPorts),
    };

    const readOnly = Boolean(herdr.checking?.() || !herdr.window());
    const baseHost = createSidebarHost(herdr, fs, () => {
      this.persistenceDirty = true;
    });
    const host = {
      ...baseHost,
      layoutOptions: () => herdr.layoutOptions?.() ?? {},
      terminalRows:
        baseHost.terminalRows ??
        ((terminal, from, count) => herdr.terminalRows?.(terminal, from, count) ?? null),
      settings: baseHost.settings ?? (() => herdr.settings?.() ?? {}),
    };
    this.discoverSettingsExtensions = () => discoverSettingsExtensions(host);
    this.controller = createArborController(host, {
      storageOptions: { readOnly },
      // Read-only only under `herdr-app check`: a cold start runs init() before the window
      // attaches, and this reader must still hydrate and reconcile the layout once it does.
      canopyStore: createCanopyStore(host, { readOnly: Boolean(herdr.checking?.()) }),
    });
    this.chromeSync = acquireSystemChromeSync(
      {
        setBadge: (text) => herdr.setBadge(text),
        setWindowTitle: (title) => herdr.setWindowTitle(title),
      },
      globalThis,
    );
    sidebarDrag.initSidebarDrag(this, cx);

    if (herdr.checking?.() || !herdr.window()) return;
    if (this.overlayMode) {
      const overlayProps = herdr.props?.() ?? {};
      const targetMachine = overlayProps.machine ?? null;
      if (MENU_OVERLAY_MODES.has(this.overlayMode) && overlayProps.overlay) {
        this.menuOverlayId = overlayProps.overlay;
        herdr.setShared(SHARED_KEYS.MENU_OPEN, { id: this.menuOverlayId, at: Date.now() });
      }
      this.overlayState.focusHandle = cx.focus_handle();
      this.overlayState.focusHandle.focus();
      if (this.overlayMode === "settings") {
        const chromeOnly = Boolean(overlayProps.chromeOnly);
        this.overlayState.settingsChromeOnly = chromeOnly;
        if (!chromeOnly) {
          cx.timer?.after?.(120, () => {
            if (!this.closed) this.overlayState?.focusHandle?.focus?.();
          });
        }
        cx.spawn(async (spawnCx) => {
          try {
            const discovered = await discoverSettingsExtensions(host);
            if (this.closed) return;
            const prevJson = JSON.stringify(this.overlayState.settingsExtensions ?? []);
            const nextJson = JSON.stringify(discovered);
            this.overlayState.settingsExtensions = discovered;
            // Resolve the tab as requested, so a legacy `canopy` / `bars` tab reaches its extension.
            const resolvedTab = resolveSettingsTab(overlayProps.settingsTab ?? this.overlayState.settingsTab, discovered);
            const tabChanged = resolvedTab !== this.overlayState.settingsTab;
            const reopen =
              (chromeOnly && !findSettingsExtension(this.overlayState.settingsTab, discovered)) ||
              (!chromeOnly && findSettingsExtension(resolvedTab, discovered));
            if (reopen) {
              openArborSettingsOverlay(herdr, {
                settingsTab: resolvedTab,
                extensions: discovered,
                replaceOverlayId: overlayProps.overlay ?? null,
              });
              return;
            }
            if (tabChanged) {
              this.overlayState.settingsTab = resolvedTab;
            }
            if (tabChanged || prevJson !== nextJson) {
              spawnCx.notify();
            }
          } catch {}
        });
        if (chromeOnly) return;
      }
      if (this.overlayMode === "switcher") {
        const args = { herdr, controller: this.controller, overlayState: this.overlayState, overlayProps, cx };
        return initSwitcherOverlay({ ...args, isClosed: () => this.closed, snapshot: () => this.snapshot() });
      }
      if (this.overlayMode === "archive-confirm") return;
      if (this.overlayMode === "session-menu") {
        const args = { controller: this.controller, overlayState: this.overlayState, overlayProps, cx };
        return initSessionMenuOverlay({ ...args, snapshot: () => this.snapshot(), isClosed: () => this.closed });
      }
      this.overlayState.agents = this.controller.getKnownAgents(targetMachine);
      this.overlayState.agentsLoading = true;
      cx.spawn(async (spawnCx) => {
        try {
          const agents = await this.controller.refreshKnownAgents(targetMachine);
          if (!this.closed) {
            this.overlayState.agents = agents;
            this.overlayState.agentsLoading = false;
            spawnCx.notify();
          }
        } catch {
          if (!this.closed) {
            this.overlayState.agentsLoading = false;
            spawnCx.notify();
          }
        }
      });

      if (this.overlayMode === "workspace-menu" && overlayProps.workspaceKey) {
        const initialSnap = this.snapshot();
        this.overlayState.recentSessions = this.controller.getRecentSessions(
          overlayProps.workspaceKey,
          initialSnap.now,
          initialSnap,
        );
        this.overlayState.historyLoading = true;
        cx.spawn(async (spawnCx) => {
          try {
            const recent = await this.controller.discoverRecentSessions({
              workspaceKey: overlayProps.workspaceKey,
              folder: overlayProps.folder ?? null,
              machine: targetMachine,
              home: targetMachine ? "" : herdr.home(),
              snapshot: this.snapshot(),
            });
            if (!this.closed) {
              this.overlayState.recentSessions = recent;
              this.overlayState.historyLoading = false;
              spawnCx.notify();
            }
          } catch {
            if (!this.closed) {
              this.overlayState.historyLoading = false;
              spawnCx.notify();
            }
          }
        });
      }
      return;
    }

    this.startLiveRuntime(cx);
  }

  startLiveRuntime(cx) {
    if (this.liveRuntimeStarted || this.closed || this.overlayMode) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.liveRuntimeStarted = true;
    sidebarDrag.ensureSidebarDragRuntime(this, cx);

    cx.spawn(async (spawnCx) => {
      try {
        // Hydrate the Canopy Store (ADR 0019) beside the registry: system chrome reads it, and the
        // first Canopy reader to hydrate in this window reconciles the layout with it.
        await Promise.all([this.controller.loadPersistence(), this.controller.canopy.hydrate()]);
        if (!this.closed && !herdr.checking?.() && herdr.window()) {
          this.controller.canopy.reconcileLayout();
          this.syncSystemChrome(this.snapshot());
          spawnCx.notify();
          this.refreshGit(spawnCx);
        }
      } catch {}
    });
    cx.spawn(async () => {
      try {
        await this.controller.refreshKnownAgents(null);
      } catch {}
    });

    this.refreshMachines(cx);
    // Defer initial Git probes out of init() to avoid Herdr layout.switch init-time exec stalls;
    // the first render() (needsGitRefresh) and post-loadPersistence() callback trigger refreshGit immediately once mounted.
    this.refreshBlockedSnippets(cx);
    startSidebarCommandLoop(herdr, cx, () => this.closed, {
      discoverExtensions: this.discoverSettingsExtensions,
    });
    cx.timer.every(15000, (tickCx) => {
      if (this.closed || herdr.window()?.visible === false) return;
      this.refreshMachines(tickCx);
      this.refreshGit(tickCx);
      this.refreshBlockedSnippets(tickCx);
      const minute = Math.floor(Date.now() / 60000);
      if (minute !== this.lastNotifiedMinute) {
        this.lastNotifiedMinute = minute;
        tickCx.notify();
      }
    });
  }

  async close(cx) {
    this.closed = true;
    if (this.menuOverlayId && herdr.shared?.(SHARED_KEYS.MENU_OPEN)?.id === this.menuOverlayId) {
      try {
        herdr.setShared(SHARED_KEYS.MENU_OPEN, null);
      } catch {}
    }
    if (this.overlayState) this.overlayState.closed = true;
    this.sessionRowState?.closeGuard?.dispose?.();
    this.overlayState?.forgetGuard?.dispose?.();
    this.wsClickToken += 1;
    sidebarDrag.closeSidebarDrag(this);
    try {
      this.scroll?.release?.();
    } catch {}
    try {
      this.overlayScroll?.release?.();
      this.overlayState?.focusHandle?.release?.();
      if (this.overlayState) this.overlayState.focusHandle = null;
      releaseInlineRename(this.sessionRowState, this.overlayState?.sessionMenu, this.overlayState?.historyRename);
      releaseNarrowRail(this.railState);
    } catch {}
    releaseSwitcherOverlay(this.overlayState);
    this.controller?.close?.();
    if (!herdr.checking?.() && herdr.window()) {
      try {
        // Herdr cancels close() after 250 ms: cap the flush at 200 ms (remote writes retry next start).
        const deadline = new Promise((resolve) => {
          try {
            cx?.timer?.after?.(CLOSE_FLUSH_BUDGET_MS, () => resolve());
          } catch {
            resolve();
          }
        });
        await this.controller?.flushPersistence?.({ isolated: true, deadline });
      } catch {}
    }
  }

  scheduleFlush(cx) {
    if (this.closed || this.flushScheduled || !this.persistenceDirty) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.flushScheduled = true;
    cx.timer.after(250, (timerCx) => {
      this.flushScheduled = false;
      if (this.closed || !this.persistenceDirty) return;
      this.persistenceDirty = false;
      timerCx.spawn(async () => {
        try {
          await this.controller.flushPersistence();
        } catch {}
      });
    });
  }

  refreshGit(cx, snap = null) {
    if (this.closed || herdr.checking?.() || !herdr.window()) return;
    const currentSnap = snap ?? this.snapshot();
    cx.spawn(async (spawnCx) => {
      try {
        const changed = await this.controller.refreshGit(currentSnap, {
          onUpdate: () => {
            if (!this.closed) spawnCx.notify();
          },
          spawn: (task) => {
            if (this.closed) return;
            spawnCx.spawn(async (watchCx) => {
              await task(() => {
                if (!this.closed) watchCx.notify();
              });
            });
          },
        });
        // Accent identity rides on the Git probe: then pull settings.json + host sidecar overrides (LWW).
        const colorsChanged = await this.controller.refreshWorkspaceColors(currentSnap).catch(() => false);
        if (!this.closed && (changed || colorsChanged)) spawnCx.notify();
      } catch {}
    });
  }

  refreshBlockedSnippets(cx, snap = null) {
    if (this.closed || herdr.checking?.() || !herdr.window()) return;
    if (herdr.window()?.visible === false) return;
    const currentSnap = snap ?? this.snapshot();
    cx.spawn(async (spawnCx) => {
      try {
        const changed = await this.controller.refreshBlockedSnippets(currentSnap, {
          onUpdate: () => {
            if (!this.closed) spawnCx.notify();
          },
        });
        if (!this.closed && changed) spawnCx.notify();
      } catch {}
    });
  }

  refreshMachines(cx) {
    if (this.closed || herdr.checking?.() || !herdr.window()) return;
    cx.spawn(async (spawnCx) => {
      try {
        const res = await herdr.hc(["machine", "ls", "--json"]);
        if (this.closed) return;
        if (res.code === 0) {
          const parsed = JSON.parse(res.stdout);
          const next = (parsed.machines ?? []).filter((m) => !m.temporary);
          if (JSON.stringify(next) !== JSON.stringify(this.remoteMachines)) {
            this.remoteMachines = next;
            spawnCx.notify();
          }
        }
      } catch {}
    });
  }

  syncSystemChrome(snap) {
    if (this.closed || this.overlayMode || herdr.checking?.() || !herdr.window()) return;
    const canopy = this.controller.canopy.get();
    this.chromeSync?.sync(
      resolveSystemChromeInput({
        spaces: snap.spaces,
        panes: snap.panes,
        agents: snap.agents,
        focused: snap.focused,
        canopy,
        acknowledged: this.controller.registry.getDismissedDone(),
      }),
    );
  }

  snapshot() {
    return {
      spaces: herdr.spaces(),
      panes: herdr.panes(),
      agents: herdr.agents(),
      terminals: herdr.terminals(),
      focused: herdr.focused(),
      machines: herdr.machines(),
      remoteMachines: this.remoteMachines,
      home: herdr.home(),
      layout: herdr.layout(),
      layoutOptions: herdr.layoutOptions?.() ?? {},
      window: herdr.window(),
      now: Date.now(),
    };
  }

  // The pointer entering or leaving the Expanded Sidebar; leaving re-renders so a held order
  // re-sorts at once.
  setPointerInSidebar(hovered, cx) {
    if (this.pointerInSidebar === hovered) return;
    this.pointerInSidebar = hovered;
    if (!hovered) cx.notify();
  }

  setHoveredRow(key, hovered, cx) {
    const next = hovered ? key : this.hoveredRowKey === key ? null : this.hoveredRowKey;
    if (next === this.hoveredRowKey) return;
    this.hoveredRowKey = next;
    cx.notify();
  }

  renderHeader(t, vm, win) {
    return renderSidebarHeader(t, win, {
      locale: vm.locale ?? DEFAULT_LOCALE,
      onSearch: () => this.controller.openSearch(),
      onAddFolder: () => this.controller.openNavigator({ machine: null, snapshot: this.snapshot() }),
      onToggleSidebar: () =>
        this.controller.toggleSidebar({
          layout: herdr.layout(),
          window: herdr.window(),
          layoutOptions: herdr.layoutOptions?.() ?? {},
        }),
    });
  }

  renderInbox(t, vm) {
    return renderSidebarInbox(t, vm, {
      controller: this.controller,
      herdr,
      hoverState: this.inboxHoverState,
      locale: vm.locale ?? DEFAULT_LOCALE,
    });
  }

  renderTodo(t, vm) {
    return renderSidebarTodo(t, vm, {
      view: this,
      controller: this.controller,
      herdr,
      hoverState: this.todoHoverState,
      locale: vm.locale ?? DEFAULT_LOCALE,
      todoPreview: this.todoPreview ?? null,
    });
  }

  renderSession(t, session, depth, baseIndent = 26, locale = null) {
    return renderSessionRows(t, session, depth, baseIndent, {
      view: this,
      controller: this.controller,
      rowState: this.sessionRowState,
      herdr,
      locale: locale ?? this.controller.registry.getSettings?.()?.locale ?? DEFAULT_LOCALE,
      snapshot: () => this.snapshot(),
    });
  }

  renderFooter(t, locale = DEFAULT_LOCALE) {
    return renderSidebarFooter(t, {
      locale,
      onHerdrSettings: () => herdr.run("app.settings"),
      onArborSettings: () => openArborSettingsOverlay(herdr),
      onAddMachine: () => herdr.run("mod.open", { name: "machine-add" }),
    });
  }

  render(cx) {
    const t = herdr.theme();
    const overlayProps = herdr.props?.() ?? {};
    const overlayMode = overlayProps.overlayMode ?? this.overlayMode;
    if (overlayMode) {
      return renderArborOverlay({
        mode: overlayMode,
        overlayProps,
        overlayState: this.overlayState,
        theme: t,
        controller: this.controller,
        snapshot: this.snapshot(),
        readSnapshot: () => this.snapshot(),
        close: () => {
          if (overlayProps.overlay) herdr.closeOverlay(overlayProps.overlay);
        },
        openArchiveConfirm: (inspection, at) => openArchiveConfirmOverlay(herdr, inspection, at),
        openSettingsTab: (settingsTab, extensions) =>
          openArborSettingsOverlay(herdr, {
            settingsTab,
            extensions,
            replaceOverlayId: overlayProps.overlay ?? null,
          }),
      });
    }

    const win = herdr.window();
    if (!this.liveRuntimeStarted && !herdr.checking?.() && win) {
      this.startLiveRuntime(cx);
    }
    const visible = win?.visible !== false;
    const snap = this.snapshot();
    if (visible && this.windowVisible === false) {
      this.refreshMachines(cx);
      this.refreshGit(cx, snap);
      this.refreshBlockedSnippets(cx, snap);
    } else if (visible && !herdr.checking?.() && win) {
      if (this.controller.needsGitRefresh(snap)) {
        this.refreshGit(cx, snap);
      }
      if (this.controller.needsBlockedSnippetRefresh(snap)) {
        this.refreshBlockedSnippets(cx, snap);
      }
    }
    this.windowVisible = visible;

    this.controller.setOrderHold(
      orderHoldActive({
        pointerInside: this.pointerInSidebar && !this.lastNarrow,
        dragging: sidebarDrag.isSidebarDragActive(this),
        menuOpenedAt: herdr.shared?.(SHARED_KEYS.MENU_OPEN)?.at ?? null,
        renaming: Boolean(this.sessionRowState?.editing),
        windowActive: win?.active !== false,
        visible,
        now: snap.now,
      }),
    );
    const vm = this.controller.sync(snap);
    const locale = vm.locale ?? DEFAULT_LOCALE;
    sidebarDrag.consumeSidebarDragHandoff(this, cx);
    this.syncSystemChrome(snap);
    if (this.persistenceDirty) {
      this.scheduleFlush(cx);
    }

    scheduleReveal({
      state: this.revealState,
      controller: this.controller,
      snapshot: () => this.snapshot(),
      isClosed: () => this.closed,
      cx,
    });
    this.lastNarrow = Boolean(vm.narrow);
    this.lastRailWidth = vm.rail?.width ?? 76;
    if (vm.narrow) {
      if (sidebarDrag.isSidebarDragActive(this)) sidebarDrag.cancelSidebarDrag(this, null, "narrow");
      sidebarDrag.clearSidebarTreeBounds(this);
      // The rail has its own root, so the sidebar root's hover exit may never arrive.
      this.pointerInSidebar = false;
      return renderNarrowRail(t, vm, {
        view: this,
        herdr,
        controller: this.controller,
        state: this.railState,
        snapshot: () => this.snapshot(),
        isClosed: () => this.closed,
        cx,
      });
    }

    this.sidebarDropRendered = false;
    const todoPreview = sidebarDrag.readSidebarTodoPreview(this, locale);
    this.todoPreview = todoPreview;
    const showTodoSurface = Boolean(vm.todo.visible || todoPreview.addTarget.visible);
    this.todoSurfaceVisible = showTodoSurface;
    if (!showTodoSurface) {
      sidebarDrag.recordSidebarTodoBounds(this, null);
    }

    const treeCtx = {
      view: this,
      controller: this.controller,
      herdr,
      locale,
      snapshot: () => this.snapshot(),
    };
    const treeRows = [];
    vm.machines.forEach((machine, idx) => {
      if (vm.showMachineHeaders) {
        treeRows.push(...renderMachineHeader(t, machine, idx === 0, treeCtx));
      }
      if (!machine.collapsed) {
        treeRows.push(...renderTreeNodes(t, machine.nodes, treeRows.length, treeCtx));
      }
    });

    const fallbackSidebarDrop = !this.sidebarDropRendered
      ? (this.dragRuntime?.preview({ tabId: null, locale }) ?? null)
      : null;
    if (fallbackSidebarDrop) {
      treeRows.unshift(renderSidebarDetachDropBanner(t, fallbackSidebarDrop, 6, locale));
    }
    const todoRemoveBanner = renderSidebarTodoRemoveBanner(t, todoPreview.removeTarget, locale);
    if (todoRemoveBanner) {
      treeRows.unshift(todoRemoveBanner);
    }
    scrollRevealIntoView(this.revealState, this.scroll, cx);

    return sidebarDrag.attachSidebarDragListeners(
      v_flex()
        .id("arbor-sidebar-root")
        .size_full()
        .min_h(0)
        .bg(t.chrome)
        .text_size(TYPE.md)
        .on_size_change((sz) => sidebarDrag.recordSidebarRootBounds(this, sz))
        .on_mouse_move((e) => sidebarDrag.recordSidebarRootBounds(this, e?.bounds))
        .on_hover((hovered, hoverCx) => this.setPointerInSidebar(hovered, hoverCx))
        .child(this.renderHeader(t, vm, win))
        .when(vm.inbox.visible, (el) => el.child(this.renderInbox(t, vm)))
        .when(showTodoSurface, (el) => el.child(this.renderTodo(t, vm)))
        .child(
          v_flex()
            .id("arbor-tree")
            .flex_1()
            .min_h(0)
            .px(SPACE.s3)
            .py(SPACE.s2)
            .gap(SPACE.s1)
            .overflow_y_scrollbar()
            .track_scroll(this.scroll)
            .on_size_change((sz) => sidebarDrag.recordSidebarTreeBounds(this, sz))
            .on_mouse_move((e) => sidebarDrag.recordSidebarTreeBounds(this, e?.bounds))
            .when(treeRows.length === 0, (el) => el.child(renderEmptyTree(t, treeCtx)))
            .children(treeRows),
        )
        .child(this.renderFooter(t, locale)),
      this,
    );
  }
}
