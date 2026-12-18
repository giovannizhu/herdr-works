// Arbor Status Bar (`28px` Canopy window footer):
// Renders configurable global and focused-pane Telemetry Chips from
// its Canopy Store (ADR 0019) and the VM-scoped Telemetry Hub (ADR 0004),
// coordinates deduplicated `setBadge` / `setWindowTitle` system integration,
// and attaches to the Telemetry Hub with one call (`core/canopy-telemetry.js`).

import { View, div, image, svg } from "gpui-kit";
import { ScrollHandle, h_flex } from "gpui-base";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";
import * as fs from "fs/promises";
import * as herdr from "herdr";
import { canopyStorePort, createCanopyStore } from "./core/canopy-store.js";
import { attachCanopyTelemetry } from "./core/canopy-telemetry.js";
import {
  ACCOUNT_USAGE_POPUP_WIDTH,
  estimateAccountUsagePopupHeight,
  projectAccountUsageSummary,
} from "./core/account-usage-summary.js";
import {
  computeMachineSummaryAnchor,
  estimateMachineSummaryHeight,
  hexAlpha,
  projectMachineSummary,
  readMachineSummaryViewport,
  resolveHostHealthColors,
} from "./core/machine-summary.js";
import { projectStatusBarRow } from "./core/telemetry-row.js";
import { PEEK_FEED_STATUS_KEY } from "./core/agent-status.js";
import { acquireSystemChromeSync, resolveSystemChromeInput } from "./core/system-chrome.js";
import {
  openMachineSummaryOverlay,
  renderMachineSummaryPopup,
} from "./machine-summary-popup.js";
import {
  openAccountUsageOverlay,
  renderAccountUsagePopup,
} from "./account-usage-popup.js";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import {
  STATUS_ROLE,
  isPopupRole,
  rendersComposer,
  resolveStatusRole,
  shouldShowComposerGear,
} from "./core/status-role.js";
import {
  createComposerMount,
  disposeComposerMount,
  focusComposerSoon,
  renderComposerDialog,
  renderComposerGear,
  renderComposerMount,
} from "./composer-view.js";

const stop = (_e, cx) => cx.stop_propagation();
// Herdr cancels close() after 250 ms: the composer's last Canopy file write gets 200 ms of it.
const CLOSE_FLUSH_BUDGET_MS = 200;
// Arbor sidebar registry: its `dismissedDone` holds the Mark as read stamps (`core/session-read.js`).
const REGISTRY_SHARED_KEY = "herdr-works.arbor.registry";

/** Herdr's UI zoom factor, 1 when unset or invalid (overlay geometry is in zoomed pixels). */
function readZoom() {
  const zoom = Number(herdr.settings?.()?.zoom);
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

function renderStatusProgramIcon(chip, size, color) {
  const iconPath = chip.programIcon || chip.program?.icon || null;
  if (!iconPath) return null;
  const shouldTint = chip.programIcon ? Boolean(chip.programTint) : Boolean(chip.program?.tint);
  return shouldTint
    ? svg(iconPath).size(size).flex_none().text_color(color)
    : image(iconPath).w(size).h(size).flex_none();
}

function renderStatusChip(t, chip, tr, handlers = {}) {
  if (chip.kind === "identity") {
    const pic = renderStatusProgramIcon(chip, 13, t.dim);
    return h_flex()
      .id("arbor-status-identity")
      .min_w(0)
      .gap(SPACE.s3)
      .items_center()
      .when(Boolean(pic), (el) => el.child(pic))
      .child(
        div()
          .min_w(0)
          .truncate()
          .when(Boolean(chip.detail), (el) => el.flex_none())
          .font_medium()
          .text_color(t.foreground)
          .child(chip.programName),
      )
      .when(Boolean(chip.detail), (el) =>
        el
          .child(div().flex_none().text_color(t.dim).child("·"))
          .child(div().min_w(0).truncate().text_color(t.muted).child(chip.detail)),
      );
  }

  if (chip.kind === "status") {
    // Status colour is the Agent Status token the row resolved (core/agent-status.js).
    const ink = t[chip.token] ?? t.muted;
    if (chip.status === "working") {
      return h_flex()
        .id("arbor-status-pane-status")
        .flex_none()
        .gap(SPACE.s2)
        .items_center()
        .child(
          svg("mods/workspace-chrome/spinner.svg")
            .size(12)
            .flex_none()
            .text_color(ink)
            .spin(900),
        )
        .child(div().text_size(TYPE.sm).text_color(ink).child(chip.text));
    }
    if (chip.status === "blocked") {
      return div()
        .id("arbor-status-pane-status")
        .flex_none()
        .px(SPACE.s3)
        .h(18)
        .flex()
        .items_center()
        .rounded(RADIUS.sm)
        .bg(hexAlpha(ink, "26"))
        .text_size(TYPE.xs)
        .font_semibold()
        .text_color(ink)
        .child(chip.text);
    }
    if (chip.status === "done") {
      return h_flex()
        .id("arbor-status-pane-status")
        .flex_none()
        .gap(SPACE.s2)
        .items_center()
        .child(div().size(7).flex_none().rounded(RADIUS.pill).bg(ink))
        .child(div().text_size(TYPE.sm).text_color(t.muted).child(chip.text));
    }
    return null;
  }

  if (chip.kind === "folder") {
    return div()
      .id("arbor-status-folder")
      .min_w(0)
      .truncate()
      .text_color(t.dim)
      .child(chip.text);
  }

  if (chip.kind === "host") {
    const healthColors = resolveHostHealthColors(t, chip.health, t.chrome);
    return h_flex()
      .id("arbor-status-host")
      .flex_none()
      .gap(SPACE.s3)
      .items_center()
      .rounded(RADIUS.sm)
      .px(SPACE.s2)
      .h(20)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(tr("status.host.tooltip"))
      .on_mouse_down("left", (e, downCx) => {
        handlers.onRecordChipPress?.(e);
        stop(e, downCx);
      })
      .on_click((e, clickCx) => {
        clickCx.stop_propagation();
        if (handlers.onOpenMachineSummary) {
          handlers.onOpenMachineSummary(e);
        } else {
          openMachineSummaryOverlay(herdr, e?.position ?? null);
        }
      })
      .child(svg(`mods/workspace-chrome/${chip.icon}.svg`).size(13).flex_none().text_color(healthColors.icon))
      .child(div().text_color(t.muted).child(chip.text))
      .when(Boolean(chip.badge), (el) =>
        el.child(
          div()
            .px(SPACE.s2)
            .h(16)
            .rounded(RADIUS.sm)
            .flex()
            .items_center()
            .bg(healthColors.badgeBg)
            .text_size(TYPE.xs)
            .font_semibold()
            .text_color(healthColors.badgeText)
            .child(chip.badge),
        ),
      );
  }

  if (chip.kind === "cpu_ram") {
    const hasBar = Number.isFinite(chip.memPct);
    const fillPx = hasBar ? Math.max(2, Math.round((22 * chip.memPct) / 100)) : 0;
    const meterColor = chip.critical ? (t.ansi3 ?? t.muted) : t.muted;
    return h_flex()
      .id("arbor-status-cpu-ram")
      .flex_none()
      .gap(SPACE.s2)
      .items_center()
      .when(Boolean(chip.cpuText), (el) =>
        el.child(div().text_color(t.muted).child(chip.cpuText)),
      )
      .when(Boolean(chip.cpuText && chip.ramText), (el) =>
        el.child(div().text_color(t.dim).child("·")),
      )
      .when(Boolean(chip.ramText), (el) =>
        el.child(div().text_color(meterColor).child(chip.ramText)),
      )
      .when(hasBar, (el) =>
        el.child(
          div()
            .w(22)
            .h(4)
            .rounded(RADIUS.pill)
            .overflow_hidden()
            .bg(t.border)
            .child(
              div()
                .h(4)
                .w(fillPx)
                .rounded(RADIUS.pill)
                .bg(meterColor),
            ),
        ),
      );
  }

  if (chip.kind === "git_sync" || chip.kind === "branch") {
    const label = chip.text.replace(/^⎇\s*/, "");
    return h_flex()
      .id(chip.kind === "git_sync" ? "arbor-status-git-sync" : "arbor-status-branch")
      .min_w(0)
      .gap(SPACE.s2)
      .items_center()
      .child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none().text_color(t.dim))
      .child(div().min_w(0).truncate().text_color(t.muted).child(label));
  }

  if (chip.kind === "agents") {
    const clickable = Boolean(chip.action?.kind === "focus-blocked");
    return h_flex()
      .id("arbor-status-agents")
      .flex_none()
      .gap(SPACE.s2)
      .items_center()
      .rounded(RADIUS.sm)
      .px(SPACE.s2)
      .h(20)
      .when(clickable, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip(tr("status.agents.focusBlockedTooltip"))
          .on_mouse_down("left", stop)
          .on_click((_e, clickCx) => {
            clickCx.stop_propagation();
            if (chip.action.pane) {
              herdr.run("pane.focus", { pane: chip.action.pane });
            } else if (chip.action.terminal) {
              herdr.run("agent.focus", { terminal: chip.action.terminal });
            }
          }),
      )
      .child(div().size(6).rounded(RADIUS.pill).flex_none().bg(chip.blocked > 0 ? t.blocked : t.dim))
      .child(div().text_color(t.muted).child(chip.text))
      .when(Boolean(chip.blockedText), (el) =>
        el
          .child(div().text_color(t.dim).child("·"))
          .child(div().font_medium().text_color(t.blocked).child(chip.blockedText)),
      );
  }

  if (chip.kind === "palette") {
    return div()
      .id("arbor-status-palette")
      .flex_none()
      .px(SPACE.s2)
      .h(20)
      .rounded(RADIUS.sm)
      .flex()
      .items_center()
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tr("status.palette.tooltip"))
      .on_mouse_down("left", stop)
      .on_click((_e, clickCx) => {
        clickCx.stop_propagation();
        herdr.run("app.palette");
      })
      .child(chip.text);
  }

  if (chip.kind === "context") {
    const fillPx = Math.max(2, Math.round((28 * chip.pct) / 100));
    const meterColor = chip.critical ? (t.ansi3 ?? t.muted) : t.muted;
    return h_flex()
      .flex_none()
      .gap(SPACE.s2)
      .items_center()
      .child(
        div()
          .text_size(TYPE.sm)
          .text_color(meterColor)
          .child(chip.text),
      )
      .child(
        div()
          .w(28)
          .h(4)
          .rounded(RADIUS.pill)
          .overflow_hidden()
          .bg(t.border)
          .child(
            div()
              .h(4)
              .w(fillPx)
              .rounded(RADIUS.pill)
              .bg(meterColor),
          ),
      );
  }

  if (chip.kind === "quota") {
    const color = chip.empty ? t.dim : chip.critical ? (t.ansi3 ?? t.muted) : t.muted;
    return div()
      .flex_none()
      .text_color(color)
      .child(chip.text);
  }

  if (chip.kind === "global_quota") {
    const color = chip.empty ? t.dim : chip.critical ? (t.ansi3 ?? t.muted) : t.muted;
    return h_flex()
      .id("arbor-status-quota")
      .flex_none()
      .gap(SPACE.s2)
      .items_center()
      .rounded(RADIUS.sm)
      .px(SPACE.s2)
      .h(20)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(tr("status.quota.tooltip"))
      .on_mouse_down("left", (e, downCx) => {
        handlers.onRecordChipPress?.(e);
        stop(e, downCx);
      })
      .on_click((e, clickCx) => {
        clickCx.stop_propagation();
        if (handlers.onOpenAccountUsage) {
          handlers.onOpenAccountUsage(e);
        } else {
          openAccountUsageOverlay(herdr, e?.position ?? null);
        }
      })
      .child(div().text_color(color).child(chip.text));
  }

  return div()
    .flex_none()
    .text_color(chip.critical ? (t.ansi3 ?? t.muted) : t.muted)
    .child(chip.text);
}

export default class ArborStatus extends View {
  init(props, cx) {
    this.closed = false;
    this.hub = null;
    this.telemetry = null;
    this.wakeResolve = null;
    this.chipPressEvent = null;
    this.lastViewport = null;
    // One instance, one role: the status bar, one of its popups, or the composer (ADR 0019).
    this.role = resolveStatusRole(props, herdr.props?.());
    const isPopupMode = isPopupRole(this.role);
    this.liveRuntimeStarted = false;
    this.scroll = isPopupMode ? ScrollHandle.new() : null;
    this.focusHandle = isPopupMode ? cx.focus_handle() : null;
    this.chromeSync = acquireSystemChromeSync(
      {
        setBadge: (text) => herdr.setBadge(text),
        setWindowTitle: (title) => herdr.setWindowTitle(title),
      },
      globalThis,
    );
    // Canopy settings (ADR 0019): defaults until hydration adopts the shared value or loads the file.
    this.canopyStore = createCanopyStore(canopyStorePort(herdr, fs), {
      readOnly: Boolean(herdr.checking?.()),
    });
    this.composerMount =
      rendersComposer(this.role)
        ? createComposerMount(cx, {
            store: this.canopyStore,
            getZoom: readZoom,
          })
        : null;

    this.startLiveRuntime(cx);
  }

  startLiveRuntime(cx) {
    if (this.liveRuntimeStarted || this.closed) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.liveRuntimeStarted = true;

    // The first Canopy reader to hydrate in this window reconciles the layout (ADR 0019).
    this.canopyStore.hydrateInTask(cx, {
      isLive: () => !this.closed && Boolean(herdr.window()),
      onHydrated: (taskCx) => taskCx.notify(),
    });

    // The composer edits Canopy settings only; telemetry and commands belong to the status bar.
    if (rendersComposer(this.role)) {
      focusComposerSoon(this.composerMount, cx);
      return;
    }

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

    if (this.role === STATUS_ROLE.MACHINE_SUMMARY) {
      this.focusHandle?.focus?.();
      const spaces = herdr.spaces();
      const activeSpace = spaces.find((s) => s.active) ?? spaces[0] ?? null;
      const activeKey = activeSpace?.machine ?? "local";
      const snap = this.hub?.getSnapshot?.()?.machines?.[activeKey];
      if (!snap || snap.health !== "ready" || !Number.isFinite(snap.sampledAt)) {
        this.telemetry.probeNow("machine");
      }
      return;
    }

    if (this.role === STATUS_ROLE.ACCOUNT_USAGE) {
      this.focusHandle?.focus?.();
      const spaces = herdr.spaces();
      const activeSpace = spaces.find((s) => s.active) ?? spaces[0] ?? null;
      const activeMachine = activeSpace?.machine ?? null;
      const snap = this.hub?.getSnapshot?.()?.quotas?.[activeMachine ?? "local"];
      if (!snap?.updatedAt && !snap?.refreshing) {
        this.telemetry.refreshAccountUsage(activeMachine);
      }
      return;
    }

    this.telemetry.reconcile(cx);
    this.startCommandLoop(cx);
  }

  resolveStatusPopupAnchor(clickEvent, popupHeight, popupWidth = undefined) {
    const pressEvent =
      clickEvent === null
        ? null
        : clickEvent?.bounds || clickEvent?.position
          ? clickEvent
          : this.chipPressEvent;
    this.chipPressEvent = null;
    const viewport = readMachineSummaryViewport(globalThis, herdr) ?? this.lastViewport;
    const zoom = readZoom();
    const rawSidebarWidth = Number(herdr.shared?.("herdr-works.arbor.sidebarWidth"));
    const sidebarWidth =
      Number.isFinite(rawSidebarWidth) && rawSidebarWidth > 0 ? rawSidebarWidth : null;
    return computeMachineSummaryAnchor({
      viewport,
      popupHeight,
      ...(popupWidth ? { popupWidth } : {}),
      triggerBounds: pressEvent?.bounds ?? null,
      pointerPosition: pressEvent?.position ?? null,
      sidebarWidth,
      zoom,
    });
  }

  openMachineSummary(clickEvent = null) {
    const spaces = herdr.spaces();
    const activeSpace = spaces.find((s) => s.active) ?? spaces[0] ?? null;
    const summary = projectMachineSummary({
      machines: herdr.machines(),
      spaces,
      agents: herdr.agents(),
      telemetry: this.hub?.getSnapshot?.() ?? null,
      activeMachine: activeSpace?.machine ?? null,
      readStamps: herdr.shared(REGISTRY_SHARED_KEY)?.dismissedDone ?? null,
      locale: readSharedLocale(herdr),
    });
    const popupHeight = estimateMachineSummaryHeight({ cards: summary.cards });
    return openMachineSummaryOverlay(herdr, this.resolveStatusPopupAnchor(clickEvent, popupHeight));
  }

  openAccountUsage(clickEvent = null) {
    const spaces = herdr.spaces();
    const activeSpace = spaces.find((s) => s.active) ?? spaces[0] ?? null;
    const summary = projectAccountUsageSummary({
      activeMachine: activeSpace?.machine ?? null,
      telemetry: this.hub?.getSnapshot?.() ?? null,
      now: Date.now(),
      locale: readSharedLocale(herdr),
    });
    const popupHeight = estimateAccountUsagePopupHeight({ cards: summary.cards });
    return openAccountUsageOverlay(
      herdr,
      this.resolveStatusPopupAnchor(clickEvent, popupHeight, ACCOUNT_USAGE_POPUP_WIDTH),
    );
  }

  startCommandLoop(cx) {
    if (typeof herdr.nextCommand !== "function") return;
    cx.spawn(async () => {
      while (!this.closed) {
        let cmd = null;
        try {
          cmd = await herdr.nextCommand();
        } catch {
          break;
        }
        if (this.closed || !cmd) break;
        const name = typeof cmd === "string" ? cmd : cmd?.command ?? cmd?.name ?? "";
        if (name === "machine-summary") {
          this.openMachineSummary(null);
        } else if (name === "account-usage") {
          this.openAccountUsage(null);
        }
      }
    });
  }

  async close(cx) {
    this.closed = true;
    this.chipPressEvent = null;
    disposeComposerMount(this.composerMount);
    try {
      this.scroll?.release?.();
    } catch {}
    this.scroll = null;
    const telemetry = this.telemetry;
    this.telemetry = null;
    if (this.wakeResolve) {
      const wake = this.wakeResolve;
      this.wakeResolve = null;
      wake();
    }
    // Bounded: in-flight probes settle or the hub's budget runs out, and the composer's pending
    // Canopy write gets at most CLOSE_FLUSH_BUDGET_MS (250 ms quit budget).
    try {
      await Promise.all([telemetry?.detach(cx), this.flushComposerWithin(cx, CLOSE_FLUSH_BUDGET_MS)]);
    } catch {}
  }

  async flushComposerWithin(cx, budgetMs) {
    const composer = this.composerMount?.composer;
    if (!composer) return;
    const deadline = new Promise((resolve) => {
      try {
        cx?.timer?.after?.(budgetMs, () => resolve());
      } catch {
        resolve();
      }
    });
    await Promise.race([Promise.resolve().then(() => composer.flush()).catch(() => {}), deadline]);
  }

  readLiveContext() {
    const spaces = herdr.spaces();
    const panes = herdr.panes();
    const agents = herdr.agents();
    const terminals = herdr.terminals();
    const focused = herdr.focused();
    const activeSpace = spaces.find((s) => s.active) ?? spaces[0] ?? null;
    const focusedPane =
      (focused?.pane ? panes.find((p) => p.pane === focused.pane) : null) ??
      panes.find((p) => p.focused) ??
      null;
    const focusedTab = focusedPane
      ? (activeSpace?.tabs?.find((tb) => tb.id === focusedPane.tab) ?? null)
      : (activeSpace?.tabs?.find((tb) => tb.active) ?? null);
    const focusedTerminal = focusedPane?.terminal
      ? (terminals.find((tm) => tm?.address === focusedPane.terminal) ?? null)
      : null;

    return { spaces, panes, focused, activeSpace, focusedPane, focusedTab, focusedTerminal, agents };
  }

  render(cx) {
    // Cold start can run init() before the window attaches; render() retries the deferred start.
    if (!this.liveRuntimeStarted && !herdr.checking?.() && herdr.window()) {
      this.startLiveRuntime(cx);
    }
    const t = herdr.theme();
    const win = herdr.window();
    const locale = readSharedLocale(herdr);
    const tr = createTranslator(locale);
    const liveVp = readMachineSummaryViewport(globalThis, herdr);
    if (liveVp) {
      this.lastViewport = liveVp;
    }

    if (rendersComposer(this.role)) {
      const renderComposer = this.role === STATUS_ROLE.DIALOG ? renderComposerDialog : renderComposerMount;
      return renderComposer({
        state: this.composerMount,
        theme: t,
        locale,
        close: () => {
          const oid = herdr.props?.()?.overlay;
          if (oid) herdr.closeOverlay(oid);
        },
      });
    }

    if (this.role === STATUS_ROLE.MACHINE_SUMMARY) {
      const spaces = herdr.spaces();
      const activeSpace = spaces.find((s) => s.active) ?? spaces[0] ?? null;
      return renderMachineSummaryPopup({
        theme: t,
        machines: herdr.machines(),
        spaces,
        agents: herdr.agents(),
        telemetry: this.hub?.getSnapshot?.() ?? null,
        activeMachine: activeSpace?.machine ?? null,
        readStamps: herdr.shared(REGISTRY_SHARED_KEY)?.dismissedDone ?? null,
        locale,
        scrollHandle: this.scroll,
        focusHandle: this.focusHandle,
        onFocusBlocked: (target) => {
          if (!target) return;
          const oid = herdr.props?.()?.overlay;
          if (oid) herdr.closeOverlay(oid);
          if (target.pane) {
            herdr.run("pane.focus", { pane: target.pane });
          } else if (target.terminal) {
            herdr.run("agent.focus", { terminal: target.terminal });
          }
        },
        onClose: () => {
          const oid = herdr.props?.()?.overlay;
          if (oid) herdr.closeOverlay(oid);
        },
      });
    }

    if (this.role === STATUS_ROLE.ACCOUNT_USAGE) {
      const spaces = herdr.spaces();
      const activeSpace = spaces.find((s) => s.active) ?? spaces[0] ?? null;
      const activeMachine = activeSpace?.machine ?? null;
      return renderAccountUsagePopup({
        theme: t,
        activeMachine,
        telemetry: this.hub?.getSnapshot?.() ?? null,
        now: Date.now(),
        locale,
        scrollHandle: this.scroll,
        focusHandle: this.focusHandle,
        onRefresh: () => {
          this.telemetry?.refreshAccountUsage(activeMachine);
        },
        onClose: () => {
          const oid = herdr.props?.()?.overlay;
          if (oid) herdr.closeOverlay(oid);
        },
      });
    }

    if (this.telemetry && win && !herdr.checking?.()) {
      this.telemetry.reconcile(cx);
    }

    const canopy = this.canopyStore.get();
    const { spaces, panes, focused, activeSpace, focusedPane, focusedTab, focusedTerminal, agents } =
      this.readLiveContext();

    // Deduplicated VM-singleton OS window title & macOS Dock badge sync
    if (!herdr.checking?.() && win) {
      this.chromeSync.sync(
        resolveSystemChromeInput({
          spaces,
          panes,
          agents,
          focused,
          canopy,
          acknowledged: herdr.shared(REGISTRY_SHARED_KEY)?.dismissedDone ?? null,
        }),
      );
    }

    const row = projectStatusBarRow({
      activeSpace,
      focusedPane,
      focusedTab,
      focusedTerminal,
      agents,
      spaces,
      readStamps: herdr.shared(REGISTRY_SHARED_KEY)?.dismissedDone ?? null,
      peekFeedStatus: herdr.shared(PEEK_FEED_STATUS_KEY) ?? null,
      machines: herdr.machines(),
      keys: herdr.keys(),
      platform: win?.platform ?? "macos",
      home: herdr.home?.() ?? "",
      canopy,
      telemetry: this.hub?.getSnapshot?.() ?? null,
      now: Date.now(),
      locale,
    });

    if (!row.visible) {
      return div().size_full().bg(t.chrome);
    }

    const chipHandlers = {
      onRecordChipPress: (e) => {
        this.chipPressEvent = e ?? null;
      },
      onOpenMachineSummary: (e) => this.openMachineSummary(e),
      onOpenAccountUsage: (e) => this.openAccountUsage(e),
    };

    return h_flex()
      .id("arbor-status-bar")
      .size_full()
      .px(SPACE.s6)
      .gap(SPACE.s8)
      .items_center()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(TYPE.sm)
      .text_color(t.muted)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(SPACE.s6)
          .items_center()
          .overflow_hidden()
          .children(
            row.left
              .map((chip) => renderStatusChip(t, chip, tr, chipHandlers))
              .filter(Boolean),
          ),
      )
      .when(row.right.length > 0, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .gap(SPACE.s6)
            .items_center()
            .children(
              row.right
                .map((chip) => renderStatusChip(t, chip, tr, chipHandlers))
                .filter(Boolean),
            ),
        ),
      )
      // Without Arbor's sidebar, the gear is the way into the composer (ADR 0019).
      .when(shouldShowComposerGear(herdr.layout?.()), (el) =>
        el.child(renderComposerGear({ theme: t, tr, open: () => herdr.run("mod.open", { name: "arbor-status" }) })),
      );
  }
}
