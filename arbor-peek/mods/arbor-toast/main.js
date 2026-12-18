// Arbor Toast: capsule-native notification stack (`"toast": "arbor-toast"` +
// bottom-end `Popup` host `"arbor-toast-host"` on `work-body`) and the two sub-views of each
// PiP Peek Window (`openOverlay({ kind: "window", key: "arbor-pip:<terminal>", frame: "none",
// layout })`): `role: "peek-header"`, the 50px draggable header, and `role: "peek-body"`, the
// transcript-fed quick-reply body (ADR 0010).

import { View, div } from "gpui-kit";
import { Popup, v_flex } from "gpui-base";
import * as herdr from "herdr";
import { DEFAULT_LOCALE, readSharedLocale } from "./core/i18n.js";
import {
  SHARED_KEYS,
  buildHostSnapshot,
  createToastTailReader,
  dispatchToastAction,
  resolveToastViewModel,
} from "./core/toast-model.js";
import {
  TOAST_STACK_BOTTOM_OFFSET_PX,
  buildPreviewToastPayloads,
  computeNextExpiryDelayMs,
  dismissToastById,
  enqueueToastPayload,
  normalizeToastQueue,
  pauseToastHover,
  pruneExpiredToasts,
  resumeToastHover,
} from "./core/toast-queue.js";
import {
  OPEN_PIPS_SHARED_KEY,
  PEEK_BODY_ROLE,
  PEEK_ELAPSED_TICK_MS,
  PEEK_FEED_STATUS_KEY,
  PEEK_HEADER_ROLE,
  applyAdaptivePeekHeight,
  applyPeekStatusOverride,
  buildPeekOverlaySpec,
  claimPeekRegistration,
  createPeekRegistryToken,
  executePeekCollapse,
  executePeekFocus,
  executePeekPromote,
  registerOpenPip,
  releasePeekRegistration,
  peekRegistryOverlay,
  PEEK_REGISTRY_OVERLAYS_KEY,
  resolvePeekHeaderViewModel,
  resolvePreviewPeekTarget,
  syncPeekTerminalEnd,
  updatePeekRegistry,
} from "./core/peek-window.js";
import { TOAST_STACK_GAP, renderToastCard } from "./toast-cards.js";
import { renderPeekHeader } from "./peek-header.js";
import { PeekBodySession, notePeekPointer } from "./peek-body-session.js";
import { readLogicalViewport, readZoom } from "./core/viewport.js";
import { SYSTEM_NOTIFY_TEST_STATUS_KEY, acquireSystemNotifier } from "./core/system-notify.js";
import {
  TEST_SYSTEM_NOTIFICATION_COMMAND,
  createSystemNotifyTestRunner,
} from "./core/system-notify-test.js";

let nextReceiverSeq = 0;

function createSystemNotifyHost() {
  return {
    checking: () => Boolean(herdr.checking?.()),
    window: () => (typeof herdr.window === "function" ? herdr.window() : null),
    shared: (key) => herdr.shared(key),
    setShared: (key, value) => herdr.setShared(key, value),
    settings: () => (typeof herdr.settings === "function" ? herdr.settings() : {}),
    exec: (command, args, options) => herdr.exec(command, args, options),
    ...(typeof herdr.terminalRows === "function"
      ? { terminalRows: (terminal, from, count) => herdr.terminalRows(terminal, from, count) }
      : {}),
    spaces: () => herdr.spaces(),
    panes: () => herdr.panes(),
    agents: () => herdr.agents(),
    terminals: () => herdr.terminals(),
    home: () => (typeof herdr.home === "function" ? herdr.home() : ""),
  };
}

function getSystemNotifier() {
  return acquireSystemNotifier(createSystemNotifyHost());
}

function setSharedIfChanged(key, value) {
  const prev = herdr.shared(key);
  if (JSON.stringify(prev) === JSON.stringify(value)) return false;
  herdr.setShared(key, value);
  return true;
}

function hasToastHostInLayout(node) {
  if (!node || typeof node !== "object") return false;
  if (Array.isArray(node.floating)) {
    for (const f of node.floating) {
      if (f?.content?.mod === "arbor-toast" && f?.content?.props?.mode === "host") {
        return true;
      }
    }
  }
  if (Array.isArray(node.children)) {
    for (const c of node.children) {
      if (hasToastHostInLayout(c)) return true;
    }
  }
  return false;
}

export default class ArborToast extends View {
  init(initProps, cx) {
    this.closed = false;
    this.isHost = false;
    this.isPeekHeader = false;
    this.peekBody = null;
    this.forwarded = false;
    this.dispatchedSystemNotification = false;
    this.systemNotifier = null;
    this.systemNotifyTestRunner = null;
    this.copiedIds = new Set();
    this.expiryToken = 0;
    this.scheduledDeadline = null;
    this.peekTickToken = 0;
    this.peekTickActive = false;
    this.lastViewportLogical = null;
    this.openPipOverlays = new Map();
    this.peekTerminal = null;
    this.pipToken = null;
    this.peekOverlay = null;
    this.peekEndWatch = null;
    this.tailReader = null;
    this.locale = DEFAULT_LOCALE;
    this.initProps = initProps ?? null;
    this.liveRuntimeStarted = false;

    if (herdr.checking?.() || !herdr.window()) return;

    this.startLiveRuntime(herdr.props() ?? initProps ?? {}, cx);
  }

  startLiveRuntime(rawProps, cx) {
    if (this.liveRuntimeStarted || this.closed) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.liveRuntimeStarted = true;

    // Synchronous frame-1 warm hydration from shared("herdr-works.arbor.settings")
    this.locale = readSharedLocale(herdr);

    const p = rawProps && typeof rawProps === "object" ? rawProps : {};
    if (p.role === PEEK_HEADER_ROLE) {
      this.isPeekHeader = true;
      this.peekTerminal =
        typeof p.terminal === "string" && p.terminal.trim() ? p.terminal.trim() : null;
      this.claimPeekRegistration(p.pipToken, p.overlay);
      return;
    }
    this.tailReader = createToastTailReader({
      hc: (args) => herdr.hc(args),
      ...(typeof herdr.terminalRows === "function"
        ? { terminalRows: (terminal, from, count) => herdr.terminalRows(terminal, from, count) }
        : {}),
    });

    if (p.role === PEEK_BODY_ROLE) {
      this.peekBody = new PeekBodySession();
      this.peekBody.init(p, cx);
      return;
    }

    if (p.mode === "host") {
      this.isHost = true;
      this.systemNotifier = getSystemNotifier();
      this.systemNotifyTestRunner = createSystemNotifyTestRunner({
        notifier: this.systemNotifier,
        getNotifier: () => {
          this.systemNotifier = getSystemNotifier();
          return this.systemNotifier;
        },
        readLocale: () => readSharedLocale(herdr),
        readStatus: () => herdr.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY),
        publishStatus: (status) => setSharedIfChanged(SYSTEM_NOTIFY_TEST_STATUS_KEY, status),
        isClosed: () => this.closed,
      });
      setSharedIfChanged(SHARED_KEYS.TOAST_HOST, true);
      this.startCommandLoop(cx);
      return;
    }

    if (!this.dispatchedSystemNotification) {
      this.dispatchedSystemNotification = true;
      getSystemNotifier()
        .notify(p)
        .catch(() => {});
    }

    if (Boolean(herdr.shared(SHARED_KEYS.TOAST_HOST)) || hasToastHostInLayout(herdr.layout())) {
      this.forwardToHostQueue(p, cx);
    }
  }

  async close(_cx) {
    this.closed = true;
    this.expiryToken += 1;
    this.scheduledDeadline = null;
    this.stopPeekElapsedTimer();
    this.tailReader?.close?.();
    this.peekBody?.close?.();
    if (this.isHost) {
      this.systemNotifyTestRunner = null;
      this.systemNotifier?.close?.();
      this.systemNotifier = null;
      if (!herdr.checking?.() && herdr.window()) {
        setSharedIfChanged(SHARED_KEYS.TOAST_HOST, false);
      }
    }
    if (
      this.isPeekHeader &&
      this.peekTerminal &&
      !herdr.checking?.() &&
      herdr.window()
    ) {
      // Only this window's own claim: a window reopened under the same key (to resize) has
      // already claimed the terminal, and must keep suppressing its toasts.
      const terminal = this.peekTerminal;
      updatePeekRegistry(herdr, (reg) => releasePeekRegistration(reg, terminal, this.pipToken));
    }
  }

  // The Peek header owns its terminal's entry in the open-Peek registry. A window opened with a
  // `pipToken` (main.js, or the body's resize reopen) takes over that claim; otherwise it makes
  // its own. The claim records the window's live overlay id, which `close-peek:<terminal>` closes.
  claimPeekRegistration(token, overlay = null) {
    if (!this.peekTerminal || herdr.checking?.() || !herdr.window()) return;
    this.pipToken = typeof token === "string" && token ? token : this.pipToken || createPeekRegistryToken();
    if (typeof overlay === "string" && overlay) this.peekOverlay = overlay;
    const terminal = this.peekTerminal;
    const pipToken = this.pipToken;
    const overlayId = this.peekOverlay ?? null;
    updatePeekRegistry(herdr, (reg) => claimPeekRegistration(reg, terminal, pipToken, overlayId));
  }

  // The window closes itself when its terminal ends: its layout has no terminal block, so
  // Herdr won't. syncPeekTerminalEnd closes from a timer, outside this render.
  closePeekIfTerminalEnded(p, cx) {
    if (this.closed || !this.peekTerminal || herdr.checking?.() || !herdr.window()) return;
    this.peekEndWatch = syncPeekTerminalEnd(
      this.peekEndWatch,
      { terminal: this.peekTerminal, overlay: p.overlay, fallbackOverlay: this.peekOverlay, pipToken: this.pipToken },
      herdr,
      cx,
    );
  }

  stopPeekElapsedTimer() {
    this.peekTickToken += 1;
    this.peekTickActive = false;
  }

  syncPeekElapsedTimer(cx, needsLiveTick) {
    const win = herdr.window();
    const shouldTick =
      !this.closed &&
      !herdr.checking?.() &&
      Boolean(win) &&
      win.visible !== false &&
      Boolean(needsLiveTick);

    if (!shouldTick) {
      if (this.peekTickActive) {
        this.stopPeekElapsedTimer();
      }
      return;
    }

    if (this.peekTickActive) return;
    this.peekTickActive = true;
    const token = ++this.peekTickToken;

    const scheduleNext = (timerHostCx) => {
      timerHostCx.timer.after(PEEK_ELAPSED_TICK_MS, (tickCx) => {
        if (this.closed || token !== this.peekTickToken) return;
        const curWin = herdr.window();
        if (!curWin || curWin.visible === false) {
          this.peekTickActive = false;
          return;
        }
        tickCx.notify();
        scheduleNext(tickCx);
      });
    };
    scheduleNext(cx);
  }

  readWindowLogicalViewport() {
    const logical = readLogicalViewport(globalThis, this.readCurrentZoom());
    if (logical) this.lastViewportLogical = logical;
    return this.lastViewportLogical;
  }

  readCurrentZoom() {
    return readZoom(herdr.settings?.());
  }

  unregisterPipTerminal(terminal) {
    const key = typeof terminal === "string" ? terminal.trim() : "";
    if (!key) return;
    this.openPipOverlays.delete(key);
    if (!herdr.checking?.() && herdr.window()) {
      updatePeekRegistry(herdr, (reg) => releasePeekRegistration(reg, key, null));
    }
  }

  // Close `terminal`'s Peek window by the id its header recorded (a resize reopen changes the
  // id), falling back to the one `openOverlay` returned here, then release its registry entry.
  closePeekWindow(terminal) {
    const entry = this.openPipOverlays.get(terminal);
    const live = peekRegistryOverlay(
      { overlays: herdr.shared(PEEK_REGISTRY_OVERLAYS_KEY) ?? {} },
      terminal,
    );
    for (const id of new Set([live, entry?.overlayId].filter(Boolean))) herdr.closeOverlay(id);
    this.unregisterPipTerminal(terminal);
  }

  resolveTrackedPip(explicitTerminal = null) {
    const key = typeof explicitTerminal === "string" ? explicitTerminal.trim() : "";
    if (key && this.openPipOverlays.has(key)) {
      return { terminal: key, ...this.openPipOverlays.get(key) };
    }
    let latest = null;
    for (const [terminal, entry] of this.openPipOverlays.entries()) {
      latest = { terminal, ...entry };
    }
    return latest;
  }

  openPeekWindow(sessionMeta, cx) {
    const terminal =
      typeof sessionMeta?.terminal === "string" && sessionMeta.terminal.trim()
        ? sessionMeta.terminal.trim()
        : "";
    if (this.closed || !terminal) return null;
    const viewport = this.readWindowLogicalViewport();
    const zoom = this.readCurrentZoom();
    const { cascadeIndex } = registerOpenPip(herdr.shared(OPEN_PIPS_SHARED_KEY), terminal);
    const pipToken = createPeekRegistryToken();
    const rawSpec = buildPeekOverlaySpec(sessionMeta, viewport, { zoom, cascadeIndex, pipToken });
    const spec = applyAdaptivePeekHeight(rawSpec, sessionMeta, viewport, { zoom, cascadeIndex });
    if (!spec) return null;
    // Claim before opening, so a replaced window under this key can't drop the entry.
    updatePeekRegistry(herdr, (reg) => claimPeekRegistration(reg, terminal, pipToken));
    const overlayId = herdr.openOverlay(spec);
    this.openPipOverlays.delete(terminal);
    this.openPipOverlays.set(terminal, {
      overlayId: overlayId ?? null,
      spaceId: sessionMeta.spaceId ?? null,
      tabId: sessionMeta.tabId ?? null,
      paneId: sessionMeta.paneId ?? null,
    });
    return overlayId;
  }

  startCommandLoop(cx) {
    if (typeof herdr.nextCommand !== "function") return;
    cx.spawn(async (loopCx) => {
      while (!this.closed) {
        const cmd = await herdr.nextCommand();
        if (this.closed || !cmd) break;
        const name = typeof cmd === "string" ? cmd : cmd?.command ?? cmd?.name ?? "";
        const args = typeof cmd === "object" && cmd?.args ? cmd.args : {};
        if (name === "clear" || name === "dismiss") {
          setSharedIfChanged(SHARED_KEYS.TOAST_QUEUE, []);
          loopCx.notify();
        } else if (name === "close-peek" || name.startsWith("close-peek:")) {
          const suffixTerminal = name.startsWith("close-peek:")
            ? name.slice("close-peek:".length).trim()
            : null;
          const explicitTerminal = suffixTerminal || args?.terminal || null;
          if (explicitTerminal) {
            this.closePeekWindow(explicitTerminal);
          } else {
            const terminals = new Set([
              ...this.openPipOverlays.keys(),
              ...Object.keys(herdr.shared(PEEK_REGISTRY_OVERLAYS_KEY) ?? {}),
            ]);
            for (const terminal of terminals) this.closePeekWindow(terminal);
            updatePeekRegistry(herdr, () => ({ openPips: [], owners: {}, overlays: {} }));
          }
          loopCx.notify();
        } else if (name === "collapse-peek") {
          const target = this.resolveTrackedPip(args?.terminal);
          if (target?.overlayId && target?.terminal) {
            const vm = resolvePeekHeaderViewModel(
              {
                overlay: target.overlayId,
                terminal: target.terminal,
                spaceId: target.spaceId,
                tabId: target.tabId,
                paneId: target.paneId,
              },
              this.buildLiveSnapshot({ includeTail: false }),
            );
            this.unregisterPipTerminal(target.terminal);
            executePeekCollapse(target.overlayId, vm, {
              enqueueToast: (payload) => {
                nextReceiverSeq += 1;
                const prevQueue = herdr.shared(SHARED_KEYS.TOAST_QUEUE);
                const nextQueue = enqueueToastPayload(prevQueue, payload, {
                  now: Date.now(),
                  seq: nextReceiverSeq,
                });
                setSharedIfChanged(SHARED_KEYS.TOAST_QUEUE, nextQueue);
              },
              closeOverlay: (id) => herdr.closeOverlay(id),
            });
          }
          loopCx.notify();
        } else if (name === "focus-peek") {
          const target = this.resolveTrackedPip(args?.terminal);
          if (target?.overlayId && target?.terminal) {
            const vm = resolvePeekHeaderViewModel(
              {
                overlay: target.overlayId,
                terminal: target.terminal,
                spaceId: target.spaceId,
                tabId: target.tabId,
                paneId: target.paneId,
              },
              this.buildLiveSnapshot({ includeTail: false }),
            );
            this.unregisterPipTerminal(target.terminal);
            executePeekFocus(target.overlayId, vm, {
              closeOverlay: (id) => herdr.closeOverlay(id),
              run: (cmd, cmdArgs) => herdr.run(cmd, cmdArgs),
            });
          }
          loopCx.notify();
        } else if (name === "preview" || name === "preview-single") {
          const mode = name === "preview-single" ? "single" : "stack";
          const now = Date.now();
          let q = [];
          for (const item of buildPreviewToastPayloads(this.buildLiveSnapshot(), mode)) {
            nextReceiverSeq += 1;
            q = enqueueToastPayload(q, item, { now, seq: nextReceiverSeq });
          }
          setSharedIfChanged(SHARED_KEYS.TOAST_QUEUE, q);
          loopCx.notify();
        } else if (name === "preview-peek" || name.startsWith("preview-peek:")) {
          const suffixTerminal = name.startsWith("preview-peek:")
            ? name.slice("preview-peek:".length).trim()
            : null;
          const explicitTerminal =
            suffixTerminal ||
            args?.terminal ||
            herdr.shared("herdr-works.arbor.previewPeekTerminal") ||
            null;
          const target = resolvePreviewPeekTarget(
            this.buildLiveSnapshot({ includeFocused: true }),
            { terminal: explicitTerminal },
          );
          if (target) {
            this.openPeekWindow(target, loopCx);
          }
          loopCx.notify();
        } else if (name === TEST_SYSTEM_NOTIFICATION_COMMAND) {
          loopCx.spawn(async (testCx) => {
            await this.systemNotifyTestRunner?.run?.();
            if (!this.closed) testCx.notify();
          });
        }
      }
    });
  }

  forwardToHostQueue(p, cx) {
    if (this.forwarded) return;
    this.forwarded = true;
    nextReceiverSeq += 1;
    const prevQueue = herdr.shared(SHARED_KEYS.TOAST_QUEUE);
    // No In-App Toast for a terminal whose Peek Window is open: the Peek already shows it.
    // The System Notification was dispatched before this forward and is unaffected.
    const nextQueue = enqueueToastPayload(prevQueue, p, {
      now: Date.now(),
      seq: nextReceiverSeq,
      openPeekTerminals: herdr.shared(OPEN_PIPS_SHARED_KEY),
      panes: herdr.panes(),
    });
    setSharedIfChanged(SHARED_KEYS.TOAST_QUEUE, nextQueue);

    const overlayId = p?.overlay;
    if (overlayId) {
      herdr.closeOverlay(overlayId);
      cx.timer.after(0, () => {
        herdr.closeOverlay(overlayId);
      });
    }
  }

  dismissQueueItem(queueId, cx) {
    if (!queueId) return;
    this.copiedIds.delete(queueId);
    const prev = herdr.shared(SHARED_KEYS.TOAST_QUEUE);
    const next = dismissToastById(prev, queueId);
    if (setSharedIfChanged(SHARED_KEYS.TOAST_QUEUE, next)) {
      cx?.notify?.();
    }
  }

  handleCardHover(queueId, hovered, cx) {
    if (!queueId || this.closed) return;
    const now = Date.now();
    const prev = herdr.shared(SHARED_KEYS.TOAST_QUEUE);
    const next = hovered
      ? pauseToastHover(prev, queueId, now)
      : resumeToastHover(prev, queueId, now);
    this.scheduledDeadline = null;
    if (setSharedIfChanged(SHARED_KEYS.TOAST_QUEUE, next)) {
      cx.notify();
    }
  }

  syncExpiryTimer(cx, queue) {
    const win = herdr.window();
    if (this.closed || herdr.checking?.() || !win || win.visible === false) {
      this.expiryToken += 1;
      this.scheduledDeadline = null;
      return;
    }

    const now = Date.now();
    const delayMs = computeNextExpiryDelayMs(queue, now);
    if (delayMs === null) {
      this.expiryToken += 1;
      this.scheduledDeadline = null;
      return;
    }

    const targetDeadline = now + delayMs;
    if (
      this.scheduledDeadline !== null &&
      Math.abs(this.scheduledDeadline - targetDeadline) < 25
    ) {
      return;
    }

    this.scheduledDeadline = targetDeadline;
    const token = ++this.expiryToken;
    cx.timer.after(delayMs, (timerCx) => {
      if (this.closed || token !== this.expiryToken) return;
      this.scheduledDeadline = null;
      if (herdr.window()?.visible === false) return;
      const liveQueue = normalizeToastQueue(herdr.shared(SHARED_KEYS.TOAST_QUEUE));
      const pruned = pruneExpiredToasts(liveQueue, Date.now());
      if (pruned.length !== liveQueue.length) {
        setSharedIfChanged(SHARED_KEYS.TOAST_QUEUE, pruned);
      }
      timerCx.notify();
    });
  }

  triggerAction(actionSpec, cx, vm = null) {
    dispatchToastAction(actionSpec, {
      run: (name, args) => herdr.run(name, args),
      openPeekWindow: () => {
        if (vm) this.openPeekWindow(vm, cx);
      },
      dismissQueueItem: (queueId) => this.dismissQueueItem(queueId, cx),
      closeOverlay: (id) => {
        if (id) herdr.closeOverlay(id);
      },
    });
  }

  onFocus(vm, cx) {
    this.triggerAction(vm.cardAction, cx, vm);
  }

  onPeek(vm, cx) {
    this.triggerAction(vm.peekAction, cx, vm);
  }

  onDismiss(vm, cx) {
    this.triggerAction(vm.dismissAction, cx, vm);
  }

  onCopyCommand(vm, cardKey, cx) {
    cx.write_to_clipboard(vm.command);
    this.copiedIds.add(cardKey);
    cx.notify();
  }

  maybeFetchTail(vm, cx) {
    if (this.closed || !vm?.needsTailRead || !this.tailReader) return;
    const win = herdr.window();
    if (herdr.checking?.() || !win || win.visible === false) return;

    cx.spawn(async (spawnCx) => {
      const changed = await this.tailReader.ensure(vm, {
        checking: Boolean(herdr.checking?.()),
        hasWindow: Boolean(herdr.window()),
        visible: herdr.window()?.visible !== false,
      });
      if (changed && !this.closed) {
        spawnCx.notify();
      }
    });
  }

  renderCardForProps(rawProps, snapshot, t, cx, framed) {
    let vm = resolveToastViewModel(rawProps, snapshot);
    if (vm.kind === "session" && vm.needsTailRead && this.tailReader) {
      const win = herdr.window();
      const syncResult = this.tailReader.tryReadSync?.(vm, {
        checking: Boolean(herdr.checking?.()),
        hasWindow: Boolean(win),
        visible: win?.visible !== false,
      });
      if (syncResult === true) {
        vm = resolveToastViewModel(rawProps, snapshot);
      } else if (syncResult === null) {
        this.maybeFetchTail(vm, cx);
      }
    }
    const cardKey = vm.queueId || vm.overlay || "inline";
    return renderToastCard(vm, t, {
      framed,
      isCopied: this.copiedIds.has(cardKey),
      onFocus: (targetVm, clickCx) => this.onFocus(targetVm, clickCx),
      onPeek: (targetVm, clickCx) => this.onPeek(targetVm, clickCx),
      onDismiss: (targetVm, clickCx) => this.onDismiss(targetVm, clickCx),
      onHover: (queueId, hovered, hoverCx) => this.handleCardHover(queueId, hovered, hoverCx),
      onCopy: (targetVm, key, clickCx) => this.onCopyCommand(targetVm, key, clickCx),
    });
  }

  buildLiveSnapshot({ includeFocused = false, includeTail = true, includeHome = false } = {}) {
    const snapshot = buildHostSnapshot(herdr, {
      includeFocused,
      includeHome,
      ...(includeTail ? { tailTextByKey: this.tailReader?.snapshot?.() ?? null } : {}),
    });
    this.locale = snapshot.locale;
    return snapshot;
  }

  render(cx) {
    const p = herdr.props() ?? this.initProps ?? {};
    // On cold Herdr startup/restart, `herdr.window()` can be null during `init()` and attach
    // before the first `render(cx)`. Bootstrap the live host/toast runtime once the window exists.
    if (!this.liveRuntimeStarted && !herdr.checking?.() && herdr.window()) {
      this.startLiveRuntime(p, cx);
    }

    if (this.forwarded) {
      return div().size(0);
    }

    // Subscribe every mounted arbor-toast role (host stack, inline toast, peek-header, peek-body)
    // to live shared("herdr-works.arbor.settings").locale updates on every render pass.
    this.locale = readSharedLocale(herdr);

    const t = herdr.theme();

    if (this.isPeekHeader || p.role === PEEK_HEADER_ROLE) {
      // A same-key reopen may hand this view new props: follow the claim it carries.
      if (
        this.isPeekHeader &&
        ((typeof p.pipToken === "string" && p.pipToken && p.pipToken !== this.pipToken) ||
          (typeof p.overlay === "string" && p.overlay && p.overlay !== this.peekOverlay))
      ) {
        this.claimPeekRegistration(p.pipToken, p.overlay);
      }
      const snapshot = this.buildLiveSnapshot({ includeTail: false });
      this.closePeekIfTerminalEnded(p, cx);
      const vm = applyPeekStatusOverride(
        resolvePeekHeaderViewModel(p, snapshot),
        herdr.shared(PEEK_FEED_STATUS_KEY),
      );
      this.syncPeekElapsedTimer(cx, vm.needsLiveTick);
      return renderPeekHeader(vm, t, {
        onFocus: (targetVm, _clickCx) => {
          this.unregisterPipTerminal(targetVm.terminal || this.peekTerminal);
          executePeekFocus(targetVm.overlayId, targetVm, {
            closeOverlay: (id) => herdr.closeOverlay(id),
            run: (cmd, args) => herdr.run(cmd, args),
          });
        },
        onPromote: (targetVm, _clickCx) => {
          this.unregisterPipTerminal(targetVm.terminal || this.peekTerminal);
          executePeekPromote(targetVm.overlayId, targetVm, {
            closeOverlay: (id) => herdr.closeOverlay(id),
            run: (cmd, args) => herdr.run(cmd, args),
          });
        },
        onCollapse: (targetVm, _clickCx) => {
          this.unregisterPipTerminal(targetVm.terminal || this.peekTerminal);
          executePeekCollapse(targetVm.overlayId, targetVm, {
            enqueueToast: (payload) => {
              nextReceiverSeq += 1;
              const prevQueue = herdr.shared(SHARED_KEYS.TOAST_QUEUE);
              const nextQueue = enqueueToastPayload(prevQueue, payload, {
                now: Date.now(),
                seq: nextReceiverSeq,
              });
              setSharedIfChanged(SHARED_KEYS.TOAST_QUEUE, nextQueue);
            },
            closeOverlay: (id) => herdr.closeOverlay(id),
          });
        },
        onClose: (targetVm, _clickCx) => {
          this.unregisterPipTerminal(targetVm.terminal || this.peekTerminal);
          if (targetVm.overlayId) {
            herdr.closeOverlay(targetVm.overlayId);
          }
        },
        // Where the window is after a drag: a pointer move over the header reports it.
        onPointer: (e) => notePeekPointer(this.peekTerminal, PEEK_HEADER_ROLE, e, this.readCurrentZoom()),
      });
    }

    if (this.peekBody) {
      return this.peekBody.render(p, this.buildLiveSnapshot({ includeTail: true }), t, cx, {
        tailReader: this.tailReader,
        onEnsureTail: (vm, tailCx) => this.maybeFetchTail(vm, tailCx),
      });
    }

    this.readWindowLogicalViewport();

    if (this.isHost || p.mode === "host") {
      const queue = normalizeToastQueue(herdr.shared(SHARED_KEYS.TOAST_QUEUE));
      this.syncExpiryTimer(cx, queue);
      const visibleItems = pruneExpiredToasts(queue, Date.now());
      if (visibleItems.length === 0) {
        return div();
      }

      const snapshot = this.buildLiveSnapshot();
      const children = visibleItems.map((entry) =>
        this.renderCardForProps(
          { ...entry.props, queueId: entry.id },
          snapshot,
          t,
          cx,
          true,
        ),
      );

      return Popup.new("arbor-toast-popup-stack", div().size(0))
        .anchor("bottom_right")
        .content(
          v_flex()
            .id("arbor-toast-stack")
            .pb(TOAST_STACK_BOTTOM_OFFSET_PX)
            .items_end()
            .gap(TOAST_STACK_GAP)
            .children(children),
        );
    }

    const snapshot = this.buildLiveSnapshot();
    return this.renderCardForProps(p, snapshot, t, cx, false);
  }
}
