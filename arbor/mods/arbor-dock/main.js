// Arbor Focus Dock (Variant A Bottom-Rail Hierarchy + M1 Full-Width Multi-Row):
// cross-directory Pinned Items | Dock Tabs bar,
// full-height 38px borderless flush tabs (M1 full-width 38 / 70 / 102px multi-row) with zero leading dot,
// clean untinted t.chrome + inset 2px Workspace Accent bottom rail on inactive tabs and crisp t.background +
// saturated full-width bottom Workspace Accent bar on focused tabs,
// zero-overlap reserved 22px trailing slot (status -> x on hover), quiet strip-end +,
// horizontal drag-and-drop reorder, cross-divider promotion with prominent drag-highlighted divider,
// cross-region split/detach drop targets & permanent drag-commit handoff,
// Single-Row wheel panning (38px), M1 full-width Multi-Row packing (38 / 70 / 102px),
// dynamic macOS traffic-light padding, Windows/Linux window buttons,
// and per-space remembered Files/Changes toggles with changed-file indicator.

import { View, div, svg } from "gpui-kit";
import { ScrollHandle, Popup } from "gpui-base";
import * as herdr from "herdr";
import {
  activeSpaceLocation,
  countPorcelainZChanges,
  createDockController,
} from "./core/dock-controller.js";
import {
  DOCK_NAV_CLUSTER_METRICS,
  MRU_SHARED_STATE_KEY,
  resolvePreviewHighlightPillId,
  resolvePreviewHistoryTabId,
} from "./core/dock-history.js";
import { DOCK_GEOMETRY, createDockLayout, restoreSidebarReservation } from "./core/dock-layout.js";
import { readSharedLocale, t as translate } from "./core/i18n.js";
import { RADIUS } from "./core/scale.js";
import {
  clearMruSharedState,
  closeDockOverlay,
  initDockOverlay,
  renderDockOverlayView,
} from "./mru-view.js";
import { buildSingleRowCallbacks, renderMultiRowDock, renderSingleRowDock } from "./multirow-view.js";
import { anchorFromEvent, renderDockNavCluster, startDockNavCommandLoop } from "./nav-view.js";
import {
  cancelDockDrag,
  consumeDockMenuCommand,
  createDockDragRuntime,
  handleDockMouseMove,
  handleDockMouseUp,
  pressDockPill,
  readDockDrag,
  renderDockRightControls,
  renderFallbackDropOverlay,
  renderRecentDetachChip,
  syncDockGeometry,
  trackTabDropTarget,
} from "./drop-preview.js";
import {
  renderDockDivider,
  renderPinnedPill,
  renderRecentPill,
  renderStripEndPlusButton,
} from "./pill-view.js";

const REPO_STATUS_SYMBOL = Symbol.for("herdr.repoStatus.v2");

export default class ArborDock extends View {
  init(initProps, cx) {
    const rawProps = herdr.props?.() ?? initProps ?? {};
    this.closed = false;
    this.overlayMode = rawProps?.overlayMode ?? null;
    this.overlayProps = rawProps;
    this.liveRuntimeStarted = false;
    this.windowVisible = true;
    this.sessionNonce = `dock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    // Overlay-role isolation: helper instances (`mru` dialog / `history-menu` popup) receive a
    // strictly read-only controller host (no storage or shared writes) and never spawn timers,
    // Git probes, drag listeners, or duplicate `nextCommand()` loops.
    if (this.overlayMode === "mru" || this.overlayMode === "history-menu") {
      this.controller = createDockController({
        readOnly: true,
        run: (cmd, args) => herdr.run(cmd, args),
        shared: (key) => herdr.shared(key),
      });
      initDockOverlay(this, herdr, cx, rawProps);
      return;
    }

    const host = {
      run: (cmd, args) => herdr.run(cmd, args),
      openOverlay: (spec) => herdr.openOverlay(spec),
      shared: (key) => herdr.shared(key),
      setShared: (key, val) => herdr.setShared(key, val),
      layoutOptions: () => herdr.layoutOptions?.() ?? {},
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
      invalidateLayout: () => this.dockLayout?.invalidate(),
    };
    this.controller = createDockController(host);

    this.wrapScroll = ScrollHandle.new();
    this.dirtyRepos = {};
    this.lastProbedKey = null;
    this.lastProbedAt = 0;
    this.probing = false;

    this.dragFocus = null;
    this.dragRuntime = null;
    this.hoveredPillId = null;
    this.hoveredNavButton = null;
    this.hoverCardPillId = null;
    this.hoverCardHoveredPillId = null;
    this.hoverCardToken = 0;
    this.plusAnchor = null;
    this.lastPinnedItems = [];
    this.lastRecentItems = [];
    this.lastScrollX = 0;
    this.lastAutoScrolledFocusId = null;
    this.lastDockMode = "single-row";
    this.lastLightsPadding = DOCK_GEOMETRY.row1PadLeft;
    this.lastLeadingOffset = DOCK_NAV_CLUSTER_METRICS.leadingOffset;

    this.dockLayout = createDockLayout();
    // The dock is the Drop Executor: its Drag Runtime runs every cross-region drop.
    this.dragRuntime = createDockDragRuntime(this.controller);

    if (herdr.checking?.() || !herdr.window()) return;

    this.dragFocus = cx.focus_handle();
    this.startLiveRuntime(cx);
  }

  startLiveRuntime(cx) {
    if (this.liveRuntimeStarted || this.closed || this.overlayMode) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.liveRuntimeStarted = true;
    if (!this.dragFocus && cx?.focus_handle) {
      this.dragFocus = cx.focus_handle();
    }

    // Sweep any stale persisted MRU latch left open by a prior dock instance.
    const staleMru = herdr.shared?.(MRU_SHARED_STATE_KEY);
    if (staleMru?.open === true && staleMru.sessionNonce !== this.sessionNonce) {
      clearMruSharedState(herdr);
    }

    startDockNavCommandLoop(this, herdr, cx);
    this.probeActiveChanges(cx, true);
    cx.timer.every(15000, (tickCx) => {
      if (this.closed || herdr.window()?.visible === false) return;
      this.probeActiveChanges(tickCx, false);
    });
  }

  async close(_cx) {
    this.closed = true;
    if (this.overlayMode === "mru" || this.overlayMode === "history-menu") {
      closeDockOverlay(this, herdr);
      return;
    }
    this.dragRuntime?.dispose();
    try {
      this.dragFocus?.release?.();
    } catch {}
    try {
      this.wrapScroll?.release?.();
    } catch {}
  }

  currentZoom() {
    const z = herdr.settings?.()?.zoom;
    return Number.isFinite(z) && z > 0 ? z : 1;
  }

  readSharedDirtyMap() {
    const merged = { ...this.dirtyRepos };
    const scans = globalThis[REPO_STATUS_SYMBOL];
    if (scans instanceof Map) {
      for (const [repoKey, scan] of scans.entries()) {
        if (scan?.status?.code !== 0) continue;
        try {
          const [on, root] = JSON.parse(repoKey);
          const count = countPorcelainZChanges(scan.status.stdout);
          merged[`${on ?? "local"}:${root}`] = count;
        } catch {}
      }
    }
    return merged;
  }

  probeActiveChanges(cx, force = false) {
    if (this.closed || this.probing || herdr.checking?.() || !herdr.window()) return;
    if (herdr.window()?.visible === false) return;

    const sp = herdr.spaces().find((s) => s.active);
    const loc = activeSpaceLocation(sp, herdr.panes());
    if (!loc || !loc.folder || loc.folder.startsWith("~")) return;

    const now = Date.now();
    if (!force && loc.key === this.lastProbedKey && now - this.lastProbedAt < 10000) return;

    this.probing = true;
    this.lastProbedKey = loc.key;
    this.lastProbedAt = now;

    cx.spawn(async (spawnCx) => {
      try {
        const res = await herdr.exec(
          "git",
          [
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
          ],
          { cwd: loc.folder, on: loc.machine, timeout: 4000 },
        );
        if (this.closed) return;
        const nextCount = res.code === 0 ? countPorcelainZChanges(res.stdout) : 0;
        if (this.dirtyRepos[loc.key] !== nextCount) {
          this.dirtyRepos[loc.key] = nextCount;
          spawnCx.notify();
        }
      } catch {
        if (!this.closed && this.dirtyRepos[loc.key] !== 0) {
          this.dirtyRepos[loc.key] = 0;
        }
      } finally {
        this.probing = false;
      }
    });
  }

  recordPillBounds(pillId, bounds, zoom) {
    if (!bounds) return;
    this.dockLayout.recordPill(pillId, { bounds }, zoom);
  }

  /** The pill drag state (armed or started) the Drag Runtime carries, or null. */
  get drag() {
    return readDockDrag(this.dragRuntime);
  }

  cancelDrag(cx = null, reasonOrEvent = "cancel") {
    return cancelDockDrag(this, cx, reasonOrEvent);
  }

  handleWindowMouseMove(e, cx) {
    handleDockMouseMove(this, e, cx);
  }

  handleWindowMouseUp(e, cx) {
    handleDockMouseUp(this, e, cx);
  }

  dismissHoverCard(cx = null) {
    this.hoverCardToken += 1;
    this.hoverCardHoveredPillId = null;
    if (this.hoverCardPillId !== null) {
      this.hoverCardPillId = null;
      cx?.notify?.();
    }
  }

  scheduleHoverCardClose(pillId, timerCx) {
    const token = ++this.hoverCardToken;
    timerCx.timer.after(120, (closeCx) => {
      if (
        !this.closed &&
        this.hoverCardToken === token &&
        this.hoverCardPillId === pillId &&
        this.hoveredPillId !== pillId &&
        this.hoverCardHoveredPillId !== pillId
      ) {
        this.hoverCardPillId = null;
        closeCx.notify();
      }
    });
  }

  handlePillHover(pillId, hovered, hoverCx) {
    if (hovered) {
      if (this.hoveredPillId !== pillId) {
        this.hoveredPillId = pillId;
        if (this.hoverCardPillId === pillId) {
          this.hoverCardToken += 1;
          hoverCx.notify();
          return;
        }
        this.hoverCardPillId = null;
        this.hoverCardHoveredPillId = null;
        const token = ++this.hoverCardToken;
        hoverCx.notify();
        hoverCx.timer.after(220, (timerCx) => {
          if (
            !this.closed &&
            this.hoverCardToken === token &&
            this.hoveredPillId === pillId &&
            !this.drag
          ) {
            this.hoverCardPillId = pillId;
            timerCx.notify();
          }
        });
      }
    } else if (this.hoveredPillId === pillId) {
      this.hoveredPillId = null;
      if (this.hoverCardPillId === pillId) {
        hoverCx.notify();
        this.scheduleHoverCardClose(pillId, hoverCx);
      } else {
        this.hoverCardToken += 1;
        hoverCx.notify();
      }
    }
  }

  handleHoverCardHover(pillId, hovered, hoverCx) {
    if (hovered) {
      this.hoverCardHoveredPillId = pillId;
      this.hoverCardToken += 1;
    } else if (this.hoverCardHoveredPillId === pillId) {
      this.hoverCardHoveredPillId = null;
      if (this.hoveredPillId !== pillId && this.hoverCardPillId === pillId) {
        this.scheduleHoverCardClose(pillId, hoverCx);
      }
    }
  }

  buildHoverCardHandlers() {
    return {
      onHoverCardHover: (pillId, hovered, hoverCx) =>
        this.handleHoverCardHover(pillId, hovered, hoverCx),
      onDismissHoverCard: (cx) => this.dismissHoverCard(cx),
      onFocusSplitPane: (pane, clickCx) => {
        this.dismissHoverCard(clickCx);
        this.controller.focusSplitPane(pane);
        clickCx.notify();
      },
      onDetachSplitPane: (pill, pane, clickCx) => {
        this.dismissHoverCard(clickCx);
        clickCx.spawn(async (spawnCx) => {
          try {
            await this.controller.detachSplitPane(pill, pane, {
              runtime: this.dragRuntime,
              sleep: (ms) => spawnCx.sleep(ms),
            });
          } catch {}
          if (!this.closed) {
            try {
              spawnCx.notify();
            } catch {}
          }
        });
      },
    };
  }

  // Right-click cancels an active drag; otherwise opens the pill's menu: the Workspace menu for a
  // Workspace or Branch Group, the dock Session menu for a Session (both hosted by arbor-sidebar).
  openPillMenuFromRightClick(pill, e, cx) {
    cx.stop_propagation();
    if (this.drag?.active) {
      this.cancelDrag(cx, "right-click");
      return;
    }
    this.dragRuntime?.cancel("menu");
    this.dismissHoverCard(cx);
    if (this.hoveredPillId === pill.id) this.hoveredPillId = null;
    this.controller.openPillMenu(pill, {
      at: e?.position ?? null,
      recentTabIds: (this.lastRecentItems ?? []).map((item) => item.tabId),
    });
    cx.notify();
  }

  buildHoverActionHandlers() {
    return {
      onClearDrag: () => {
        this.dragRuntime?.cancel("hover-action");
      },
      onDismissHoverCard: (cx) => this.dismissHoverCard(cx),
      onCloseClick: (pill, clickCx) => {
        if (this.hoveredPillId === pill.id) this.hoveredPillId = null;
        this.dismissHoverCard();
        this.controller.dismissPill(pill);
        clickCx.notify();
      },
    };
  }

  handleStripPlusMouseDown(e, cx) {
    this.dragRuntime?.cancel("strip-plus");
    this.dismissHoverCard(cx);
    this.plusAnchor = anchorFromEvent(e);
  }

  handleStripPlusClick(e, clickCx) {
    this.dismissHoverCard(clickCx);
    const spaces = herdr.spaces();
    const panes = herdr.panes();
    const mods = e?.modifiers ?? {};
    if (!mods.alt && (mods.shift || mods.platform || mods.control)) {
      const target = this.controller.resolveActiveWorkspaceTarget({ spaces, panes });
      if (!target) return;
      const anchor = this.plusAnchor;
      clickCx.spawn(async (spawnCx) => {
        let agents = [];
        try {
          agents = (await herdr.knownAgents?.({ on: target.machine })) ?? [];
        } catch {
          agents = [];
        }
        if (this.closed) return;
        this.controller.handleStripPlus({
          modifiers: mods,
          at: anchor,
          spaces: herdr.spaces(),
          panes: herdr.panes(),
          agents,
        });
        try {
          spawnCx.notify();
        } catch {}
      });
      return;
    }
    this.controller.handleStripPlus({
      modifiers: mods,
      at: this.plusAnchor,
      spaces,
      panes,
    });
    clickCx.notify();
  }

  render(cx) {
    if (this.overlayMode === "mru" || this.overlayMode === "history-menu") {
      return renderDockOverlayView(this, herdr);
    }

    const t = herdr.theme();
    const win = herdr.window();
    if (!this.liveRuntimeStarted && !herdr.checking?.() && win) {
      this.startLiveRuntime(cx);
    }
    const visible = win?.visible !== false;
    if (visible && this.windowVisible === false) {
      this.probeActiveChanges(cx, true);
    }
    this.windowVisible = visible;

    const sp = herdr.spaces();
    const ps = herdr.panes();
    const ag = herdr.agents();
    const rootLayout = herdr.layout();
    const curSettings = herdr.settings();
    const dirtyRepos = this.readSharedDirtyMap();

    const vm = this.controller.sync({
      home: herdr.home?.() ?? null,
      spaces: sp,
      panes: ps,
      agents: ag,
      layout: rootLayout,
      layoutOptions: herdr.layoutOptions?.() ?? {},
      window: win,
      settings: curSettings,
      dirtyRepos,
      wrappedHeight: this.dockLayout.rows().wrappedHeight,
      now: Date.now(),
    });
    this.dockLayout.setDockMode(vm.dockMode);
    const focusedPillId =
      vm.pinnedItems.find((p) => p.focused)?.id ?? vm.recentItems.find((p) => p.focused)?.id ?? null;
    if (vm.dockMode !== "multi-row" && focusedPillId && focusedPillId !== this.lastAutoScrolledFocusId) {
      if (this.dockLayout.scroll().viewportWidth > 0) {
        this.dockLayout.ensurePillVisible(focusedPillId, {
          pinnedItems: vm.pinnedItems,
          recentItems: vm.recentItems,
          showDivider: vm.showDivider,
        });
        this.lastAutoScrolledFocusId = focusedPillId;
      }
    }
    const { scrollX } = this.dockLayout.scroll();

    this.lastPinnedItems = vm.pinnedItems;
    this.lastRecentItems = vm.recentItems;
    this.lastDockRightZone = vm.dockRightZone;
    this.lastScrollX = scrollX;
    this.lastDockMode = vm.dockMode;
    this.lastLightsPadding = vm.lightsPadding + restoreSidebarReservation(vm.showRestoreSidebar);
    this.lastLeadingOffset = vm.leadingOffset ?? DOCK_NAV_CLUSTER_METRICS.leadingOffset;
    syncDockGeometry(this, vm);
    this.dragRuntime?.consumeHandoff(cx);
    consumeDockMenuCommand(this, cx);

    if (vm.activeSpace?.key && vm.activeSpace.key !== this.lastProbedKey) {
      this.probeActiveChanges(cx, true);
    }

    const isMultiRow = vm.dockMode === "multi-row";
    const locale = vm.locale ?? readSharedLocale(herdr);
    const zoom = this.currentZoom();
    const dropPreview = this.dragRuntime?.preview({ locale }) ?? { dock: null, fallback: null };
    const externalDockDrop = !this.drag?.active ? dropPreview.dock : null;
    const activeDropSlot = this.drag?.active
      ? this.drag.dropSlot
      : externalDockDrop?.zone === "pinned"
        ? externalDockDrop.dropSlot
        : null;
    const showRecentDetach = externalDockDrop?.zone === "recent";
    const showDivider = vm.showDivider || (vm.pinnedItems.length > 0 && showRecentDetach);
    const hoverActionHandlers = this.buildHoverActionHandlers();
    const hoverCardHandlers = this.buildHoverCardHandlers();
    const previewTabId = resolvePreviewHistoryTabId(this.hoveredNavButton, vm.nav);
    const previewHighlightPillId = this.drag?.active
      ? null
      : resolvePreviewHighlightPillId(previewTabId, vm.pinnedItems, vm.recentItems);
    const renderPinned = (pill, i, rowOpts = {}) =>
      renderPinnedPill(t, pill, i, {
        locale,
        isMultiRow,
        ...rowOpts,
        isDragging: Boolean(this.drag?.active && this.drag.item?.id === pill.id),
        isHovered: this.hoveredPillId === pill.id && !this.drag?.active,
        isHistoryTarget: previewHighlightPillId === pill.id,
        showHoverCard: this.hoverCardPillId === pill.id && !this.drag,
        onHover: (pillId, hovered, hoverCx) => this.handlePillHover(pillId, hovered, hoverCx),
        onSizeChange: (pillId, sz) => this.dockLayout.recordPill(pillId, { width: sz.width }, zoom),
        onMouseMove: (pillId, e) => this.recordPillBounds(pillId, e.bounds, zoom),
        onMouseDownLeft: (item, index, e, downCx) => {
          downCx.stop_propagation();
          this.dismissHoverCard(downCx);
          this.recordPillBounds(item.id, e.bounds, zoom);
          pressDockPill(this, e, { sourceZone: "pinned", sourceIndex: index, pinIndex: item.pinIndex, item });
        },
        onMouseDownRight: (item, e, downCx) => this.openPillMenuFromRightClick(item, e, downCx),
        hoverActionHandlers,
        hoverCardHandlers,
      });

    const renderRecent = (pill, j, rowOpts = {}) =>
      renderRecentPill(t, pill, j, {
        locale,
        isMultiRow,
        ...rowOpts,
        isDragging: Boolean(this.drag?.active && this.drag.item?.id === pill.id),
        isHovered: this.hoveredPillId === pill.id && !this.drag?.active,
        isHistoryTarget: previewHighlightPillId === pill.id,
        showHoverCard: this.hoverCardPillId === pill.id && !this.drag,
        onHover: (pillId, hovered, hoverCx) => this.handlePillHover(pillId, hovered, hoverCx),
        onMouseDownLeft: (item, index, e, downCx) => {
          downCx.stop_propagation();
          this.dismissHoverCard(downCx);
          pressDockPill(this, e, { sourceZone: "recent", sourceIndex: index, pinIndex: null, item });
        },
        onMouseDownRight: (item, e, downCx) => this.openPillMenuFromRightClick(item, e, downCx),
        onTabMove: (item, e, moveCx) => trackTabDropTarget(this, item, e, moveCx),
        hoverActionHandlers,
        hoverCardHandlers,
      });

    const renderDividerEl = () =>
      renderDockDivider(t, {
        drag: this.drag,
        onRecordBounds: (bounds) => this.dockLayout.recordDivider(bounds, zoom),
      });

    const renderDetachEl = () => renderRecentDetachChip(t, externalDockDrop.label, locale);

    const renderPlusEl = () =>
      renderStripEndPlusButton(t, {
        locale,
        onMouseDownLeft: (e, downCx) => this.handleStripPlusMouseDown(e, downCx),
        onMouseDownRight: (_e, rightCx) => this.dismissHoverCard(rightCx),
        onClick: (e, clickCx) => this.handleStripPlusClick(e, clickCx),
      });

    const navCluster = renderDockNavCluster(t, vm.nav, {
      locale,
      isMultiRow,
      keysList: herdr.keys?.() ?? [],
      platform: win?.platform ?? "macos",
      onBack: (clickCx) => {
        this.controller.goBack();
        clickCx.notify();
      },
      onForward: (clickCx) => {
        this.controller.goForward();
        clickCx.notify();
      },
      onHoverChange: (btn, hovered, hoverCx) => {
        const next = hovered ? btn : this.hoveredNavButton === btn ? null : this.hoveredNavButton;
        if (next !== this.hoveredNavButton) {
          this.hoveredNavButton = next;
          hoverCx.notify();
        }
      },
      onOpenHistoryMenu: (at, rightCx) => {
        this.hoveredNavButton = null;
        this.controller.openHistoryMenu({ at });
        rightCx.notify();
      },
      onClearDrag: () => {
        this.dragRuntime?.cancel("nav-click");
      },
      onDismissHoverCard: (dismissCx) => this.dismissHoverCard(dismissCx),
    });

    const stop = (_e, stopCx) => stopCx.stop_propagation();
    const showSidebarLabel = translate(locale, "dock.action.showSidebar");
    const restoreSidebarButton = vm.showRestoreSidebar
      ? div()
          .id("arbor-dock-restore-sidebar")
          .size(DOCK_GEOMETRY.restoreSidebarButtonSize)
          .flex_none()
          .flex()
          .items_center()
          .justify_center()
          .rounded(RADIUS.md)
          .cursor_pointer()
          .text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .accessibility_label(showSidebarLabel)
          .tooltip(showSidebarLabel)
          .on_mouse_down("left", stop)
          .on_mouse_down("right", stop)
          .on_click((_e, clickCx) => {
            clickCx.stop_propagation();
            this.controller.restoreSidebar({ layout: herdr.layout() });
          })
          .child(svg("mods/workspace-chrome/sidebar.svg").size(15))
      : null;

    const rightControls = renderDockRightControls(t, vm, isMultiRow, this.controller, {
      onSizeChange: (sz, sizeCx) => {
        if (this.dockLayout.measure({ zoom: this.currentZoom(), rightControlsWidth: sz.width })) {
          syncDockGeometry(this, null, { publishShared: true });
          sizeCx.notify();
        }
      },
    });

    const sharedRowProps = {
      pinnedItems: vm.pinnedItems,
      recentItems: vm.recentItems,
      showDivider,
      showRecentDetach,
      showPlus: Boolean(vm.activeSpace),
      lightsPadding: vm.lightsPadding,
      activeDropSlot,
      tabDropTarget: this.tabDropTarget,
      restoreSidebarButton,
      navCluster,
      rightControls,
      renderPinned,
      renderDivider: renderDividerEl,
      renderRecent,
      renderDetach: renderDetachEl,
      renderPlus: renderPlusEl,
      onCancelRightUp: (e, upCx) => this.cancelDrag(upCx, e),
    };

    const fallbackPreview = dropPreview.fallback;
    let bodyEl;

    if (isMultiRow) {
      const m1Metrics = this.dockLayout.metrics();
      const { packed, element } = renderMultiRowDock(t, {
        ...sharedRowProps,
        dockWidth: m1Metrics.dockWidth,
        navWidth: DOCK_NAV_CLUSTER_METRICS.clusterWidth + restoreSidebarReservation(vm.showRestoreSidebar),
        rightControlsWidth: m1Metrics.rightControlsWidth,
        wrapScroll: this.wrapScroll,
      });
      if (this.dockLayout.measure({ zoom: 1, wrappedHeight: packed.totalHeight })) {
        this.controller.syncDockHeight({
          layout: rootLayout,
          wrappedHeight: packed.totalHeight,
        });
      }
      bodyEl = element;
    } else {
      bodyEl = renderSingleRowDock(t, {
        ...sharedRowProps,
        scrollX,
        scrollIndicator: this.dockLayout.scrollIndicator(),
        ...buildSingleRowCallbacks(this, {
          scrollX,
          onSyncGeometry: () => syncDockGeometry(this, null, { publishShared: true }),
        }),
      });
    }

    const rootEl = div()
      .id("arbor-dock-root")
      .relative()
      .size_full()
      .min_w(0)
      .bg(t.chrome)
      .on_size_change((sz, sizeCx) => {
        if (this.dockLayout.measure({ zoom: this.currentZoom(), dockWidth: sz.width })) {
          syncDockGeometry(this, null, { publishShared: true });
          sizeCx.notify();
        }
      })
      .when(Boolean(this.dragFocus), (el) => el.track_focus(this.dragFocus))
      .on_key_down((e, keyCx) => {
        if (this.cancelDrag(keyCx, e)) keyCx.stop_propagation();
      })
      .on_mouse_down("right", (e, rightCx) => {
        if (this.cancelDrag(rightCx, e)) rightCx.stop_propagation();
      })
      .on_mouse_down_out((e, outCx) => this.cancelDrag(outCx, e))
      .on_window_mouse_move((e, moveCx) => this.handleWindowMouseMove(e, moveCx))
      .on_window_mouse_up("left", (e, upCx) => this.handleWindowMouseUp(e, upCx))
      .child(
        div()
          .id("arbor-dock-bottom-hairline")
          .absolute()
          .left(0)
          .right(0)
          .bottom(0)
          .h(1)
          .bg(t.border),
      )
      .child(bodyEl);

    return Popup.new("arbor-dock-fallback-drop-popup", rootEl)
      .size_full()
      .anchor("top_left")
      .when(Boolean(fallbackPreview), (p) =>
        p.content(
          renderFallbackDropOverlay(
            t,
            fallbackPreview,
            this.dragRuntime?.geometry().bounds,
            8,
            locale,
          ),
        ),
      );
  }
}
