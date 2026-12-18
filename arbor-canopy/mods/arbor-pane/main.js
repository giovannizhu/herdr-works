// Arbor Pane Header (`30px` Canopy surface):
// Renders configured Telemetry Chips (`pane.*` + `global.*`) from its Canopy Store (ADR 0019)
// and the VM-scoped Telemetry Hub (ADR 0004), keeping pane-scoped chips pointer-transparent
// while supporting click actions on global chips, <5px click-to-focus, zero-jitter in-flow
// [+ / Split / Zoom / Close] actions, a centered 6-dot unified drag grip, and the 5-zone
// translucent `herdr-works.arbor.drag` guide.

import { View, div, svg } from "gpui-kit";
import { h_flex, Popup } from "gpui-base";
import * as fs from "fs/promises";
import * as herdr from "herdr";
import { canopyStorePort, createCanopyStore } from "./core/canopy-store.js";
import { attachCanopyTelemetry } from "./core/canopy-telemetry.js";
import { projectPaneHeaderRow } from "./core/telemetry-row.js";
import { ACCOUNT_STATE_KEY } from "./core/account-bridge.js";
import { PEEK_FEED_STATUS_KEY } from "./core/agent-status.js";

// Arbor sidebar registry: its `dismissedDone` holds the Mark as read stamps (`core/session-read.js`).
const REGISTRY_SHARED_KEY = "herdr-works.arbor.registry";
import { DRAG_SHARED_KEY, createDragRuntime } from "./core/pane-drag.js";
import {
  PANE_ACCOUNT_USAGE_HEIGHT,
  PANE_ACCOUNT_USAGE_WIDTH,
  PANE_MACHINE_SUMMARY_HEIGHT,
  PANE_MACHINE_SUMMARY_WIDTH,
  SHARED_DOCK_CONTEXT_KEY,
  computePaneLaunchAnchor,
  computePanePopupAnchor,
  dispatchPanePlusClick,
  handlePanePlusPress,
  resolvePaneLaunchTarget,
} from "./core/pane-launch.js";
import { hexAlpha } from "./core/color.js";
import { RADIUS, SPACE, TYPE, disabledInk } from "./core/scale.js";
import { programInk } from "./core/program-ink.js";
import { DEFAULT_LOCALE, createTranslator, readSharedLocale, t as translate } from "./core/i18n.js";
import {
  buildPaneDragSource,
  createPaneLaunchHost,
  findPaneContext,
  findPaneFrame,
  readPaneMousePosition,
  readPaneViewportSize,
  readPaneViewportWidth,
} from "./pane-runtime.js";
import { renderPaneChip } from "./pane-chips.js";
import {
  END_PILL_HEIGHT_PX,
  END_PILL_SLOT_GAP_PX,
  END_PILL_SLOT_PX,
  END_PILL_WIDTH_PX,
  createConfirmGuard,
  paneCloseTarget,
  viewGuardPorts,
} from "./core/confirm-guard.js";

// The armed "End?" pill (Confirm Guard geometry) overlays the Zoom + Close action slots leftward
// from the strip's right edge, so the header's other action buttons never move (zero jitter).
const ACTION_SLOT_PX = END_PILL_SLOT_PX;
const ACTION_GAP_PX = END_PILL_SLOT_GAP_PX;
// Centered drag grip: three 2px dots + two 2px gaps + 6px side padding (2 * 3 + 2 * 2 + 2 * 6).
const GRIP_WIDTH_PX = 22;

const stop = (_e, cx) => cx.stop_propagation();

export default class ArborPane extends View {
  init(_props, cx) {
    this.hovered = false;
    this.widthPx = 0;
    this.plusAnchor = null;
    this.chipPressEvent = null;
    this.lastViewport = null;
    this.dragFocus = null;
    this.closed = false;
    this.hub = null;
    this.telemetry = null;
    this.wakeResolve = null;
    this.liveRuntimeStarted = false;
    // Two-step "End?" guard on the header × for a live (working / blocked) agent pane.
    this.closeGuard = createConfirmGuard(viewGuardPorts(cx));
    // Canopy settings (ADR 0019): defaults until hydration adopts the shared value or loads the file.
    this.canopyStore = createCanopyStore(canopyStorePort(herdr, fs), {
      readOnly: Boolean(herdr.checking?.()),
    });
    // The Drag Runtime owns the header's drag gesture, geometry, and drop preview, and reads the
    // pane header reveal through this store copy.
    this.dragRuntime = createDragRuntime({ region: "pane", herdr, canopy: this.canopyStore });

    this.startLiveRuntime(cx);
  }

  startLiveRuntime(cx) {
    if (this.liveRuntimeStarted || this.closed) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.liveRuntimeStarted = true;

    // Every Canopy reader hydrates: a status bar hidden at startup never runs to publish for us.
    // The first Canopy reader to hydrate in this window reconciles the layout (ADR 0019).
    this.canopyStore.hydrateInTask(cx, {
      isLive: () => !this.closed && Boolean(herdr.window()),
      onHydrated: (taskCx) => taskCx.notify(),
    });

    this.dragFocus = cx.focus_handle();
    this.telemetry = attachCanopyTelemetry(herdr, cx, {
      fs,
      onChange: () => {
        if (this.wakeResolve) {
          const wake = this.wakeResolve;
          this.wakeResolve = null;
          wake();
        }
      },
    });
    this.hub = this.telemetry.hub;

    cx.spawn(async (spawnCx) => {
      while (!this.closed) {
        await new Promise((resolve) => {
          this.wakeResolve = resolve;
        });
        if (this.closed) break;
        spawnCx.notify();
      }
    });

    this.telemetry.reconcile(cx);
  }

  async close(cx) {
    this.closed = true;
    this.closeGuard.dispose();
    this.plusAnchor = null;
    this.chipPressEvent = null;
    this.lastViewport = null;
    this.dragRuntime?.dispose();
    this.dragRuntime = null;
    try {
      this.dragFocus?.release?.();
    } catch {}
    this.dragFocus = null;
    const telemetry = this.telemetry;
    this.telemetry = null;
    if (this.wakeResolve) {
      const wake = this.wakeResolve;
      this.wakeResolve = null;
      wake();
    }
    // Bounded flush: in-flight probes settle or the hub's budget runs out (250ms quit budget).
    try {
      await telemetry?.detach(cx);
    } catch {}
  }

  // One click on the header ×: a live agent pane arms the End? pill first; others close now.
  clickClose(pane, clickCx) {
    const paneId = pane.pane;
    this.closeGuard.step(paneCloseTarget(pane), {
      onConfirm: () => herdr.run("pane.close", { pane: paneId }),
    });
    clickCx.notify();
  }

  renderConfirmClosePill(t, paneId, { tr, onClick }) {
    return div()
      .absolute()
      .right(0)
      .top(0)
      .h_full()
      .flex()
      .items_center()
      .child(
        // Opaque header-coloured base so the covered Zoom / Close icons never show through
        // the translucent blocked tint.
        div().rounded(RADIUS.sm).bg(t.background).child(this.renderConfirmPillFace(t, paneId, { tr, onClick })),
      );
  }

  renderConfirmPillFace(t, paneId, { tr, onClick }) {
    return div()
      .id(`aph-end-${paneId}`)
      .w(END_PILL_WIDTH_PX)
      .h(END_PILL_HEIGHT_PX)
      .flex_none()
      .overflow_hidden()
      .whitespace_nowrap()
      .rounded(RADIUS.sm)
      .flex()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .bg(hexAlpha(t.blocked, "24"))
      .border(1)
      .border_color(hexAlpha(t.blocked, "66"))
      .text_size(TYPE.xs)
      .font_semibold()
      .text_color(t.blocked)
      .hover((s) => s.bg(hexAlpha(t.blocked, "38")).border_color(t.blocked))
      .tooltip(tr("pane.action.confirmCloseTooltip"))
      .on_mouse_down("left", (e, downCx) => {
        this.dragRuntime?.cancel("action-button");
        stop(e, downCx);
      })
      .on_mouse_up("left", stop)
      .on_mouse_down("right", (e, downCx) => {
        this.dragRuntime?.cancel("action-button");
        stop(e, downCx);
      })
      .on_click((_e, clickCx) => {
        clickCx.stop_propagation();
        onClick(clickCx);
      })
      .child(tr("pane.action.confirmClose"));
  }

  currentZoom() {
    const z = herdr.settings?.()?.zoom;
    return Number.isFinite(z) && z > 0 ? z : 1;
  }

  // Escape / right-click cancel an active drag; returns true when it did.
  cancelPaneDragOn(e, cx) {
    const res = this.dragRuntime?.cancel(e);
    if (res?.wasActive) cx?.notify?.();
    return Boolean(res?.wasActive);
  }

  renderActionButton(t, id, iconName, tooltip, command, args, { focused = false, hovered = false, onClick = null } = {}) {
    return div()
      .id(id)
      .size(ACTION_SLOT_PX)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(RADIUS.sm)
      .cursor_pointer()
      .text_color(hovered ? t.muted : t.dim)
      .when(!hovered, (el) => el.opacity(focused ? 0.65 : 0.35))
      .hover((s) => s.bg(t.hover).text_color(t.foreground).opacity(1))
      .tooltip(tooltip)
      .on_mouse_down("left", (e, downCx) => {
        this.dragRuntime?.cancel("action-button");
        stop(e, downCx);
      })
      .on_mouse_up("left", stop)
      .on_mouse_down("right", (e, downCx) => {
        this.dragRuntime?.cancel("action-button");
        stop(e, downCx);
      })
      .on_click((_e, clickCx) => {
        clickCx.stop_propagation();
        if (onClick) onClick(clickCx);
        else herdr.run(command, args);
      })
      .child(svg(`mods/pane/${iconName}.svg`).size(14));
  }

  renderNewSessionButton(t, paneId, launchTarget, { tr, bottom, focused, hovered, compact, programBg }) {
    const targetName = launchTarget.name || tr("sidebar.workspace.defaultName");
    const targetLabel = launchTarget.branch ? `${targetName} · ${launchTarget.branch}` : targetName;
    const tooltip = tr("pane.action.newSessionTooltip", { target: targetLabel });
    const restBg = hovered ? t.hover : focused ? hexAlpha(t.foreground, "0d") : null;
    const restColor = hovered ? t.foreground : focused ? t.muted : t.dim;
    const hoverBg = hovered && !programBg ? t.selected : t.hover;

    return h_flex()
      .id(`aph-new-${paneId}`)
      .h(22)
      .when(compact, (el) => el.w(22).justify_center())
      .when(!compact, (el) => el.px(SPACE.s3).gap(SPACE.s2))
      .flex_none()
      .items_center()
      .rounded(RADIUS.sm)
      .cursor_pointer()
      .when(Boolean(restBg), (el) => el.bg(restBg))
      .text_color(restColor)
      .when(!hovered && !focused, (el) => el.opacity(0.55))
      .hover((s) => s.bg(hoverBg).text_color(t.foreground).opacity(1))
      .tooltip(tooltip)
      .on_mouse_down("left", (e, downCx) => {
        this.plusAnchor = handlePanePlusPress({
          event: e,
          dragRuntime: this.dragRuntime,
          stopPropagation: () => downCx.stop_propagation(),
          bottom,
          zoom: this.currentZoom(),
          viewportWidth: readPaneViewportWidth(),
        });
      })
      .on_mouse_up("left", stop)
      .on_mouse_down("right", (e, downCx) => {
        this.dragRuntime?.cancel("pane-launch");
        stop(e, downCx);
      })
      .on_click((e, clickCx) => {
        clickCx.stop_propagation();
        this.dragRuntime?.cancel("pane-launch");
        if (this.hovered) {
          this.hovered = false;
          clickCx.notify();
        }
        const anchor =
          this.plusAnchor ??
          computePaneLaunchAnchor(e, {
            bottom,
            zoom: this.currentZoom(),
            viewportWidth: readPaneViewportWidth(),
          });
        this.plusAnchor = null;
        dispatchPanePlusClick({
          host: createPaneLaunchHost(),
          target: launchTarget,
          modifiers: e?.modifiers,
          anchor,
          spawn: (task) => clickCx.spawn(async () => { await task(); }),
          isClosed: () => this.closed,
        });
      })
      .child(svg("mods/workspace-chrome/plus.svg").size(12).flex_none())
      .when(!compact, (el) =>
        el.child(
          div()
            .flex_none()
            .text_size(TYPE.sm)
            .font_medium()
            .child(tr("pane.action.newSession")),
        ),
      );
  }

  renderPaneGrip(t, paneId, isDraggingSelf) {
    const dotColor = isDraggingSelf ? t.accent : t.muted;
    const dotRow = () =>
      h_flex().gap(SPACE.s1).items_center()
        .child(div().size(2).rounded(RADIUS.pill).bg(dotColor))
        .child(div().size(2).rounded(RADIUS.pill).bg(dotColor))
        .child(div().size(2).rounded(RADIUS.pill).bg(dotColor));

    return div()
      .id(`arbor-pane-grip-${paneId}`)
      .absolute()
      .left(Math.max(0, Math.round(this.widthPx / 2) - GRIP_WIDTH_PX / 2))
      .top(7)
      .w(GRIP_WIDTH_PX)
      .h(16)
      .px(SPACE.s3)
      .rounded(RADIUS.sm)
      .bg(hexAlpha(t.background, "d8"))
      .flex().flex_col().items_center().justify_center().gap(SPACE.s1)
      .when(isDraggingSelf, (el) => el.cursor_grabbing())
      .when(!isDraggingSelf, (el) => el.cursor_grab())
      .child(dotRow())
      .child(dotRow());
  }

  renderDropPreviewOverlay(t, guide, bottom = false, locale = DEFAULT_LOCALE) {
    if (!guide?.zones?.length || guide.width <= 0 || guide.bodyHeight <= 0) return div();
    return div()
      .id(`arbor-pane-drop-overlay-${guide.paneId}`)
      .relative().w(guide.width).h(guide.bodyHeight)
      .bg(hexAlpha(t.background, "b2"))
      .when(!bottom, (el) => el.rounded_b(RADIUS.lg))
      .when(bottom, (el) => el.rounded_t(RADIUS.lg))
      .children(
        guide.zones.map((tile) => {
          const fill = tile.disabled
            ? hexAlpha(t.foreground, "06")
            : tile.active
              ? hexAlpha(t.accent, "2c")
              : hexAlpha(t.foreground, "0f");
          const labelText =
            tile.disabled && tile.active
              ? (guide.disabledReason || translate(locale, "drag.disabled.sameWorkspace"))
              : tile.label;
          return div()
            .id(`arbor-pane-drop-zone-${guide.paneId}-${tile.zone}`)
            .absolute().left(tile.x).top(tile.y).w(tile.width).h(tile.height)
            .px(SPACE.s2).rounded(RADIUS.md).overflow_hidden()
            .flex().items_center().justify_center().bg(fill)
            .child(
              div().min_w(0).truncate()
                .when(tile.disabled, (el) => el.text_size(TYPE.sm).text_color(disabledInk(t)))
                .when(!tile.disabled && tile.active, (el) => el.text_size(TYPE.md).font_semibold().text_color(t.foreground))
                .when(!tile.disabled && !tile.active, (el) => el.text_size(TYPE.sm).font_medium().text_color(t.muted))
                .child(labelText),
            );
        }),
      );
  }

  render(cx) {
    // Cold start can run init() before the window attaches; render() retries the deferred start.
    if (!this.liveRuntimeStarted && !herdr.checking?.() && herdr.window()) {
      this.startLiveRuntime(cx);
    }
    const baseTheme = herdr.theme();
    const win = herdr.window();
    const liveVp = readPaneViewportSize();
    if (liveVp) {
      this.lastViewport = liveVp;
    }
    if (this.telemetry && win && !herdr.checking?.()) {
      this.telemetry.reconcile(cx);
    }

    const { pane, tab, space, terminal } = findPaneContext();
    if (!pane) return div();

    const adaptedTheme = programInk(baseTheme, pane.program_background);
    const programBg = adaptedTheme ? adaptedTheme.background : null;
    const t = adaptedTheme ?? baseTheme;

    const locale = readSharedLocale(herdr);
    const tr = createTranslator(locale);
    const canopy = this.canopyStore.get();
    const spaces = herdr.spaces?.() ?? [];
    const activeSpace = spaces.find((s) => s.active) ?? spaces[0] ?? null;
    const row = projectPaneHeaderRow({
      pane,
      tab,
      terminal,
      space,
      activeSpace,
      agents: herdr.agents?.() ?? [],
      spaces,
      readStamps: herdr.shared(REGISTRY_SHARED_KEY)?.dismissedDone ?? null,
      peekFeedStatus: herdr.shared(PEEK_FEED_STATUS_KEY) ?? null,
      machines: herdr.machines?.() ?? [],
      keys: herdr.keys?.() ?? [],
      platform: win?.platform ?? "macos",
      home: herdr.home?.() ?? "",
      canopy,
      telemetry: this.hub?.getSnapshot?.() ?? null,
      widthPx: this.widthPx,
      now: Date.now(),
      locale,
      accountState: herdr.shared(ACCOUNT_STATE_KEY),
    });

    const paneId = pane.pane;
    // Confirm Guard disarms on its own (and drops its reset) when the agent leaves Working /
    // Needs you while armed.
    const closeTarget = paneCloseTarget(pane);
    const closeArmed = this.closeGuard.isArmed(closeTarget);
    const drag = this.dragRuntime;
    drag?.geometry({ paneId, tabId: pane.tab });

    const layoutBottom = findPaneFrame(herdr.layout?.())?.header?.position === "bottom";
    const bottom = layoutBottom || row.position === "bottom";
    const dragState = herdr.shared(DRAG_SHARED_KEY);
    const zoneGuide = drag?.preview({ paneId, widthPx: this.widthPx, locale }) ?? null;
    const launchTarget = resolvePaneLaunchTarget({
      pane,
      space,
      dockContext: herdr.shared(SHARED_DOCK_CONTEXT_KEY),
    });
    const compactPlus = this.widthPx > 0 && this.widthPx < 360;
    const actionsReservePx = compactPlus ? 110 : 146;
    const rawRightMaxPx =
      this.widthPx > 0
        ? Math.max(
            row.narrow ? 108 : 84,
            Math.floor(this.widthPx * (row.narrow ? 0.58 : row.rightMaxWidthPct)),
          )
        : null;
    const rightMaxPx =
      rawRightMaxPx !== null
        ? Math.min(rawRightMaxPx, Math.max(64, Math.floor((this.widthPx - actionsReservePx - 28) * 0.45)))
        : null;
    const ownsGesture = () => drag?.getState()?.meta?.paneId === paneId;
    const isDraggingSelf = Boolean(drag?.isDragging() && ownsGesture());
    const dragActive = Boolean(zoneGuide || dragState?.active || isDraggingSelf);
    const recordHeader = (bounds) =>
      drag?.geometry({ paneId, tabId: pane.tab, headerPosition: bottom ? "bottom" : "top", bounds });
    // The pane-drag rule (core/layout-mounts.js) gives this header no drag unless the layout shows
    // arbor-dock: no 6-dot grip then, and Herdr's own grip moves panes.
    const showGrip =
      (this.hovered || isDraggingSelf) &&
      (drag?.canDrag() ?? true) &&
      !dragState?.active &&
      !pane.zoomed &&
      this.widthPx >= 200;

    const chipOptions = {
      paneId,
      narrow: row.narrow,
      tr,
      onCancelDrag: () => this.dragRuntime?.cancel("pane-chip"),
      onRecordChipPress: (e) => {
        this.chipPressEvent = e ?? null;
      },
      onOpenMachineSummary: (e) => {
        const pressEvent = e?.bounds || e?.position ? e : this.chipPressEvent;
        this.chipPressEvent = null;
        const at = computePanePopupAnchor(pressEvent, {
          bottom,
          popupWidth: PANE_MACHINE_SUMMARY_WIDTH,
          popupHeight: PANE_MACHINE_SUMMARY_HEIGHT,
          zoom: this.currentZoom(),
          viewport: readPaneViewportSize() ?? this.lastViewport,
          fallbackPosition: readPaneMousePosition(),
        });
        herdr.openOverlay?.({
          mod: "arbor-status",
          kind: "popup",
          key: "arbor-machine-summary",
          width: PANE_MACHINE_SUMMARY_WIDTH,
          height: PANE_MACHINE_SUMMARY_HEIGHT,
          at: at ?? pressEvent?.position ?? "pointer",
          props: { overlayMode: "machine-summary" },
        });
      },
      onOpenAccountUsage: (e) => {
        const pressEvent = e?.bounds || e?.position ? e : this.chipPressEvent;
        this.chipPressEvent = null;
        const at = computePanePopupAnchor(pressEvent, {
          bottom,
          popupWidth: PANE_ACCOUNT_USAGE_WIDTH,
          popupHeight: PANE_ACCOUNT_USAGE_HEIGHT,
          zoom: this.currentZoom(),
          viewport: readPaneViewportSize() ?? this.lastViewport,
          fallbackPosition: readPaneMousePosition(),
        });
        herdr.openOverlay?.({
          mod: "arbor-status",
          kind: "popup",
          key: "arbor-account-usage",
          width: PANE_ACCOUNT_USAGE_WIDTH,
          height: PANE_ACCOUNT_USAGE_HEIGHT,
          at: at ?? pressEvent?.position ?? "pointer",
          props: { overlayMode: "account-usage" },
        });
      },
      onFocusBlocked: (action) => {
        if (action?.pane) {
          herdr.run("pane.focus", { pane: action.pane });
        } else if (action?.terminal) {
          herdr.run("agent.focus", { terminal: action.terminal });
        }
      },
      onOpenPalette: () => {
        herdr.run("app.palette");
      },
    };

    const headerEl = h_flex()
      .id(`arbor-pane-head-${paneId}`)
      .relative()
      .size_full()
      .px(SPACE.s4)
      .gap(SPACE.s4)
      .items_center()
      .when(!programBg, (el) => el.bg(t.background))
      .when(!programBg && bottom, (el) => el.border_t(1))
      .when(!programBg && !bottom, (el) => el.border_b(1))
      .when(!programBg, (el) => el.border_color(hexAlpha(t.border, "99")))
      .text_size(TYPE.md)
      .when(isDraggingSelf, (el) => el.opacity(0.65))
      .when(Boolean(this.dragFocus), (el) => el.track_focus(this.dragFocus))
      .on_size_change((sz, sizeCx) => {
        const w = Math.round((sz?.width ?? 0) / this.currentZoom());
        if (sz && Number.isFinite(sz.width) && Number.isFinite(sz.height)) recordHeader(sz);
        if (w > 0 && Math.abs(w - this.widthPx) >= 4) {
          this.widthPx = w;
          sizeCx.notify();
        }
      })
      .on_key_down((e, keyCx) => {
        if (this.cancelPaneDragOn(e, keyCx)) keyCx.stop_propagation();
      })
      .on_mouse_down("right", (e, rightCx) => {
        if (this.cancelPaneDragOn(e, rightCx)) rightCx.stop_propagation();
      })
      .on_mouse_down_out((e, outCx) => this.cancelPaneDragOn(e, outCx))
      .on_window_mouse_up("right", (e, upCx) => this.cancelPaneDragOn(e, upCx))
      .on_window_mouse_move((e, moveCx) => {
        if (e?.bounds) recordHeader(e.bounds);
        if (!ownsGesture()) return;
        const step = drag.move(e);
        if (step?.phase === "started") {
          try {
            this.dragFocus?.focus?.();
          } catch {}
          moveCx.notify();
        } else if (step?.phase === "cancelled" && step.changed) {
          moveCx.notify();
        }
      })
      .on_hover((hovered, hoverCx) => {
        const disarmed = this.closeGuard.hover(closeTarget.key, hovered);
        if (this.hovered !== hovered || disarmed) {
          this.hovered = hovered;
          hoverCx.notify();
        }
      })
      .on_mouse_down("left", (e) => {
        if (e?.bounds) recordHeader(e.bounds);
        drag?.press(e, { source: buildPaneDragSource(pane, tab, space, row, locale), meta: { paneId } });
      })
      .on_window_mouse_up("left", (e, upCx) => {
        if (!ownsGesture()) return;
        // A dropped header drag is handed to the dock (the Drop Executor) by the runtime.
        const res = drag.release(e, { cx: upCx });
        if (res.outcome === "click") herdr.run("pane.focus", { pane: paneId });
        else if (res.gesture?.active) upCx.notify();
      })
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(SPACE.s4)
          .items_center()
          .overflow_hidden()
          .children(
            row.left
              .map((chip) => renderPaneChip(t, chip, chipOptions))
              .filter(Boolean),
          ),
      )
      .when(row.right.length > 0, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .gap(row.narrow ? SPACE.s3 : SPACE.s4)
            .items_center()
            .overflow_hidden()
            .when(Boolean(rightMaxPx), (r) => r.max_w(rightMaxPx))
            .children(
              row.right
                .map((chip) => renderPaneChip(t, chip, chipOptions))
                .filter(Boolean),
            ),
        ),
      )
      .when(showGrip, (el) => el.child(this.renderPaneGrip(t, paneId, isDraggingSelf)))
      .child(
        h_flex()
          .id(`arbor-pane-actions-${paneId}`)
          .relative()
          .flex_none()
          .gap(ACTION_GAP_PX)
          .items_center()
          .when(dragActive, (el) => el.opacity(0.2))
          .child(
            this.renderNewSessionButton(t, paneId, launchTarget, {
              tr,
              bottom,
              focused: Boolean(pane.focused),
              hovered: this.hovered,
              compact: compactPlus,
              programBg,
            }),
          )
          .child(
            this.renderActionButton(
              t,
              `aph-r-${paneId}`,
              "split-right",
              tr("pane.action.splitRight"),
              "pane.split",
              { direction: "right", pane: paneId },
              { focused: Boolean(pane.focused), hovered: this.hovered },
            ),
          )
          .child(
            this.renderActionButton(
              t,
              `aph-d-${paneId}`,
              "split-down",
              tr("pane.action.splitDown"),
              "pane.split",
              { direction: "down", pane: paneId },
              { focused: Boolean(pane.focused), hovered: this.hovered },
            ),
          )
          .child(
            this.renderActionButton(
              t,
              `aph-z-${paneId}`,
              pane.zoomed ? "unzoom" : "zoom",
              pane.zoomed ? tr("pane.action.unzoom") : tr("pane.action.zoom"),
              "pane.zoom",
              { pane: paneId },
              { focused: Boolean(pane.focused), hovered: this.hovered },
            ),
          )
          .child(
            this.renderActionButton(
              t,
              `aph-x-${paneId}`,
              "close",
              tr("pane.action.close"),
              "pane.close",
              { pane: paneId },
              {
                focused: Boolean(pane.focused),
                hovered: this.hovered,
                onClick: (clickCx) => this.clickClose(pane, clickCx),
              },
            ),
          )
          .when(closeArmed, (el) =>
            el.child(
              this.renderConfirmClosePill(t, paneId, {
                tr,
                onClick: (clickCx) => this.clickClose(pane, clickCx),
              }),
            ),
          ),
      );

    return Popup.new(`arbor-pane-drop-popup-${paneId}`, headerEl)
      .size_full()
      .anchor(bottom ? "bottom_left" : "top_left")
      .when(Boolean(zoneGuide?.zones?.length), (p) =>
        p.content(this.renderDropPreviewOverlay(baseTheme, zoneGuide, bottom, locale)),
      );
  }
}
