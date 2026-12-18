// The Peek Window body's live state (ADR 0010): owns the composer's InputState, the Session's
// transcript feed, and the loops that keep both current while the window shows.
// - local Session: a folder watch on the transcript's folder, plus a slow safety poll
// - remote Session, or no transcript (screen fallback): a poll, fast while working or blocked
// Every loop pauses while `window().visible === false`; `render` restarts it.
// When the parsed menu's size changes (a menu is read, or answered), the window is reopened
// under its key at the height for it, from the read loop rather than from `render`; the
// new body gets `menuCount`, `resizedAt` and the draft in its props, and the new header takes
// over this terminal's open-Peek registry claim (`pipToken`) before the old one closes.
// Herdr reports no overlay position and keeps a window in place on a same-key reopen (its `at`
// is ignored), so the window grows or shrinks from its top edge. Where it is comes from the
// `frame` it opened at (in its props), or from a pointer move over its header or body after a
// drag. When growing in place would leave the screen, the window is closed and reopened moved
// up, keeping its bottom edge.
// The scroll column follows the newest output while the user is at its end: a fresh
// body, including one reopened to resize, starts pinned to the bottom.
// `close()` cancels the watch and the timers synchronously (well inside the 250 ms budget).

import * as fs from "fs/promises";
import * as herdr from "herdr";
import { InputState, ScrollHandle } from "gpui-base";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import {
  OPEN_PIPS_SHARED_KEY,
  PEEK_BODY_ROLE,
  PEEK_FEED_STATUS_KEY,
  claimPeekRegistration,
  createPeekRegistryToken,
  executePeekFocus,
  executePeekHc,
  peekFrameFromBounds,
  peekKeyBindings,
  releasePeekRegistration,
  resolvePeekBlockedDigitInput,
  resolvePeekBodyViewModel,
  resolvePeekKeyAction,
  resolvePeekResize,
  resolvePeekSubmitAction,
  updatePeekRegistry,
  updatePeekStatusOverrides,
} from "./core/peek-window.js";
import { readLogicalViewport, readZoom } from "./core/viewport.js";
import {
  REMOTE_POLL_ACTIVE_MS,
  REMOTE_POLL_IDLE_MS,
  buildChoiceCommand,
  buildReplyCommands,
  createTranscriptFeed,
  reconcileFeedStatus,
  resolveFeedTarget,
} from "./core/transcript.js";
import {
  createFollowBottom,
  followBottomOnContent,
  followBottomOnMetrics,
  followBottomOnScroll,
  followBottomSettled,
  peekContentKey,
} from "./core/peek-follow.js";
import { renderPeekBody } from "./peek-body.js";

const LOCAL_POLL_ACTIVE_MS = 3_000;
const LOCAL_POLL_IDLE_MS = 8_000;
// After Esc turns a menu down, give the agent a beat before the reply goes in.
const ESC_SETTLE_MS = 180;
// After a send, look again soon: the transcript records the prompt right away.
const AFTER_SEND_PULL_MS = 450;
// Markdown and wrapped text can settle a frame after the render that changed them: follow once
// more after this delay so the end is still in view.
const FOLLOW_SETTLE_MS = 120;
const EMPTY_FEED = Object.freeze({
  prompt: null,
  reply: null,
  interim: null,
  activity: null,
  turnOpen: false,
  menu: [],
  blockedScreen: null,
  screen: null,
  source: "none",
  version: 0,
});

let peekKeysBound = false;

// Where each open Peek Window is (logical px `{ x, y, height }`), by terminal. Every Peek role
// runs in this mod, so its header and body share this map.
const peekFrames = new Map();

/** A pointer event over a Peek Window's header or body: its bounds say where the window is now. */
export function notePeekPointer(terminal, role, event, zoom = 1) {
  const key = typeof terminal === "string" ? terminal.trim() : "";
  if (!key) return;
  const known = peekFrames.get(key) ?? null;
  const origin = peekFrameFromBounds(event?.bounds, role, zoom);
  if (origin && (origin.x !== known?.x || origin.y !== known?.y)) peekFrames.set(key, origin);
}

export function forgetPeekFrame(terminal) {
  peekFrames.delete(typeof terminal === "string" ? terminal.trim() : "");
}

function isActive(status) {
  return status === "working" || status === "blocked";
}

export class PeekBodySession {
  init(props, cx) {
    this.closed = false;
    this.props = props ?? {};
    this.sending = false;
    this.error = null;
    this.loading = true;
    this.lastStatus = null; // the status the body acts on (Herdr's, corrected by the feed)
    this.herdrStatus = null;
    this.lastVm = null;
    this.tickToken = 0;
    this.tickActive = false;
    this.watchFolderPath = null;
    this.watchHandle = null;
    this.pulling = false;
    this.resizeRequested = false;
    this.resizeScheduled = false;
    this.follow = createFollowBottom();
    this.followSettleToken = 0;
    this.followSettlePending = false;
    this.scrollHandle = ScrollHandle.new();

    const draft = typeof this.props.draft === "string" ? this.props.draft : "";
    this.hasText = Boolean(draft.trim());
    this.inputFocused = true;
    this.input = InputState.new({ value: draft });
    this.input.on("change", (_e, ecx) => {
      const raw = this.input?.value?.() ?? "";
      const digitCommand = resolvePeekBlockedDigitInput(raw, this.hasText, {
        status: this.lastStatus,
        menu: this.feed?.state?.menu ?? [],
      });
      if (digitCommand && !this.sending) {
        this.input?.set_value?.("");
        this.hasText = false;
        this.pick(digitCommand, ecx);
        return;
      }
      const next = Boolean(raw.trim());
      if (next !== this.hasText || this.error) {
        this.hasText = next;
        this.error = null;
        ecx.notify();
      }
    });
    this.input.on("submit", (_e, ecx) => this.submit(ecx));
    this.input.on("focus", (_e, ecx) => {
      this.inputFocused = true;
      ecx.notify();
    });
    this.input.on("blur", (_e, ecx) => {
      this.inputFocused = false;
      ecx.notify();
    });
    this.focusHandle = cx.focus_handle();
    // The keymap is app-wide, so install the scoped Cmd+W close binding once per mod VM.
    if (!peekKeysBound && typeof cx?.bind_keys === "function") {
      try {
        cx.bind_keys(peekKeyBindings());
        peekKeysBound = true;
      } catch {}
    }
    // A window overlay does not take the keyboard on open: ask for it, then once more after
    // the window has settled (the same pattern Herdr's own prompt uses).
    this.input.focus();
    cx.timer.after(400, () => {
      if (!this.closed) this.input?.focus();
    });

    const target = resolveFeedTarget(
      { terminals: herdr.terminals(), agents: herdr.agents() },
      this.props.terminal,
      this.props.machine,
    );
    this.remote = Boolean(target?.machine);
    this.feed = target
      ? createTranscriptFeed(
          {
            exec: (cmd, args, opts) => herdr.exec(cmd, args, opts),
            hc: (args) => herdr.hc(args),
            readTextFile: (filePath, opts) =>
              opts !== undefined ? herdr.readTextFile(filePath, opts) : herdr.readTextFile(filePath),
            readdir: (dir, opts) => fs.readdir(dir, opts),
            ...(typeof herdr.terminalRows === "function"
              ? { terminalRows: (terminal, from, count) => herdr.terminalRows(terminal, from, count) }
              : {}),
            settings: () => herdr.settings?.() ?? {},
            window: () => herdr.window?.() ?? null,
            home: () => herdr.home?.() ?? "",
          },
          target,
        )
      : null;
    if (!this.feed) this.loading = false;
  }

  close() {
    this.closed = true;
    this.tickToken += 1;
    this.tickActive = false;
    this.watchFolderPath = null;
    try {
      this.watchHandle?.cancel?.();
    } catch {}
    this.watchHandle = null;
    this.feed?.close?.();
    try {
      this.shareStatus(null);
    } catch {}
    try {
      this.input?.release?.();
    } catch {}
    this.input = null;
    this.followSettleToken += 1;
    try {
      this.scrollHandle?.release?.();
    } catch {}
    this.scrollHandle = null;
  }

  // Tell this window's header (a sibling view) when the transcript corrects Herdr's status.
  // One shared map for every open Peek Window, keyed by terminal.
  shareStatus(status) {
    const prev = herdr.shared(PEEK_FEED_STATUS_KEY) ?? null;
    const next = updatePeekStatusOverrides(prev, this.props?.terminal, status);
    if (JSON.stringify(prev ?? {}) === JSON.stringify(next)) return;
    herdr.setShared(PEEK_FEED_STATUS_KEY, next);
  }

  visible() {
    return herdr.window()?.visible !== false;
  }

  async pull(cx) {
    if (this.closed || !this.feed || this.pulling) return;
    this.pulling = true;
    let changed = false;
    try {
      changed = (await this.feed.refresh()) || changed;
      if (this.closed) return;
      if (this.feed.state.path) this.ensureWatch(cx);
      // A menu can only be up while Herdr says blocked, or while a tool call waits for its
      // result (agents whose status hooks don't report still show their permission menus).
      if (this.herdrStatus === "blocked" || this.feed.state.pendingTool) {
        changed = (await this.feed.refreshMenu()) || changed;
      } else {
        changed = this.feed.clearMenu() || changed;
      }
    } catch {
      // A failed read leaves the last good state on screen; the next tick tries again.
    } finally {
      this.pulling = false;
    }
    if (this.closed) return;
    if (this.loading) {
      this.loading = false;
      changed = true;
    }
    if (changed) cx.notify();
    this.scheduleWindowSize(cx);
  }

  ensureWatch(cx) {
    if (this.closed || this.remote || typeof herdr.watchFolder !== "function") return;
    const folder = this.feed?.folder?.();
    if (!folder || this.watchFolderPath === folder) return;
    this.watchFolderPath = folder;
    cx.spawn(async (wcx) => {
      while (!this.closed && this.watchFolderPath === folder) {
        let handle = null;
        try {
          handle = herdr.watchFolder(folder);
        } catch {
          break;
        }
        this.watchHandle = handle;
        await handle;
        if (this.closed || this.watchFolderPath !== folder) break;
        if (!this.visible()) continue;
        await this.pull(wcx);
      }
    });
  }

  syncTick(cx) {
    const shouldTick = !this.closed && Boolean(this.feed) && this.visible();
    if (!shouldTick) {
      if (this.tickActive) {
        this.tickToken += 1;
        this.tickActive = false;
      }
      return;
    }
    if (this.tickActive) return;
    this.tickActive = true;
    const token = ++this.tickToken;
    const delay = () => {
      const active = isActive(this.lastStatus);
      // No folder watch to lean on: poll at the remote pace.
      if (this.remote || !this.feed?.state?.path) {
        return active ? REMOTE_POLL_ACTIVE_MS : REMOTE_POLL_IDLE_MS;
      }
      return active ? LOCAL_POLL_ACTIVE_MS : LOCAL_POLL_IDLE_MS;
    };
    const schedule = (hostCx) => {
      hostCx.timer.after(delay(), (tcx) => {
        if (this.closed || token !== this.tickToken) return;
        if (!this.visible()) {
          this.tickActive = false;
          return;
        }
        tcx.spawn(async (scx) => this.pull(scx));
        schedule(tcx);
      });
    };
    schedule(cx);
  }

  runCommands(commands, cx, { clearInput = false } = {}) {
    if (this.closed || this.sending || !commands.length) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.sending = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (scx) => {
      const res = await executePeekHc(
        commands,
        {
          hc: (args) => herdr.hc(args),
          sleep: (ms) => new Promise((resolve) => scx.timer.after(ms, () => resolve())),
        },
        {
          checking: Boolean(herdr.checking?.()),
          hasWindow: Boolean(herdr.window()),
          locale: readSharedLocale(herdr),
          pauseMs: ESC_SETTLE_MS,
        },
      );
      if (this.closed) return;
      this.sending = false;
      if (res.ok) {
        if (clearInput && this.input) {
          this.input.set_value("");
          this.hasText = false;
        }
        this.feed?.clearMenu?.();
      } else {
        this.error = res.error;
      }
      scx.notify();
      scx.timer.after(AFTER_SEND_PULL_MS, (tcx) => {
        if (!this.closed) tcx.spawn(async (pcx) => this.pull(pcx));
      });
    });
  }

  submit(cx) {
    const action = resolvePeekSubmitAction(this.input?.value?.() ?? "", {
      status: this.lastStatus,
      menu: this.feed?.state?.menu ?? [],
    });
    if (!action) return;
    if (action.type === "command") {
      this.pick(action.command, cx);
      return;
    }
    if (action.type === "reply") {
      const commands = buildReplyCommands(this.props.terminal, action.text, {
        blocked: action.blocked,
      });
      this.runCommands(commands, cx, { clearInput: true });
    }
  }

  pick(command, cx) {
    const terminal = this.props.terminal;
    const args =
      command?.kind === "choice"
        ? buildChoiceCommand(terminal, command.key)
        : command?.kind === "key" && (command.key === "enter" || command.key === "esc")
          ? ["keys", terminal, command.key]
          : null;
    if (args) this.runCommands([args], cx);
  }

  unregisterPip() {
    const terminal = this.lastVm?.terminal || this.props?.terminal;
    if (!terminal || herdr.checking?.() || !herdr.window()) return;
    updatePeekRegistry(herdr, (reg) => releasePeekRegistration(reg, terminal, null));
    forgetPeekFrame(terminal);
  }

  closeOverlayWindow() {
    this.unregisterPip();
    if (this.props?.overlay) herdr.closeOverlay(this.props.overlay);
  }

  focusSession() {
    const vm = this.lastVm ?? {
      overlayId: this.props?.overlay ?? null,
      terminal: this.props?.terminal ?? null,
      spaceId: this.props?.spaceId ?? null,
      tabId: this.props?.tabId ?? null,
      paneId: this.props?.paneId ?? null,
    };
    this.unregisterPip();
    executePeekFocus(vm.overlayId || this.props?.overlay, vm, {
      closeOverlay: (id) => herdr.closeOverlay(id),
      run: (cmd, args) => herdr.run(cmd, args),
    });
  }

  onKey(e, cx) {
    const action = resolvePeekKeyAction(e, {
      status: this.lastStatus,
      hasText: this.hasText,
      menu: this.feed?.state?.menu ?? [],
    });
    if (!action) return;
    cx.stop_propagation();
    if (action.type === "close") {
      this.closeOverlayWindow();
    } else if (action.type === "clear-input") {
      if (this.input) {
        this.input.set_value("");
        this.hasText = false;
        this.error = null;
        cx.notify();
      }
    } else if (action.type === "command") {
      this.pick(action.command, cx);
    }
  }

  // Called after each read (menu and status changes come in through it), never from render:
  // the reopen runs in a timer, a host call where the ambient window answers viewport_size().
  scheduleWindowSize(cx) {
    if (this.closed || this.resizeRequested || this.resizeScheduled) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.resizeScheduled = true;
    cx.timer.after(0, () => {
      this.resizeScheduled = false;
      this.syncWindowSize();
    });
  }

  // The window's height follows the parsed menu: reopen it under the same key (Herdr has no
  // resize) when the height for the Session's state differs from the window's.
  syncWindowSize() {
    if (this.closed || this.resizeRequested || herdr.checking?.() || !herdr.window()) return;
    const terminal = this.props?.terminal;
    if (!terminal) return;
    const zoom = readZoom(herdr.settings?.());
    const pipToken = createPeekRegistryToken();
    const resize = resolvePeekResize(this.props, {
      status: reconcileFeedStatus(this.herdrStatus, this.feed?.state),
      menuCount: this.feed?.state?.menu?.length ?? 0,
      viewport: readLogicalViewport(globalThis, zoom),
      zoom,
      openPips: herdr.shared(OPEN_PIPS_SHARED_KEY) ?? [],
      draft: this.input?.value?.() ?? "",
      frame: peekFrames.get(terminal) ?? null,
      pipToken,
    });
    if (!resize) return;
    this.resizeRequested = true;
    // Hand the registry entry to the new window first: toasts for this terminal stay
    // suppressed whichever of the old header's close and the new header's init runs first.
    updatePeekRegistry(herdr, (reg) => claimPeekRegistration(reg, terminal, pipToken));
    // The new window's props carry where it is; a pointer move after the next drag updates it.
    forgetPeekFrame(terminal);
    // A same-key reopen stays in place, so moving the window up takes a close first.
    if (resize.move && this.props?.overlay) herdr.closeOverlay(this.props.overlay);
    herdr.openOverlay(resize.spec);
  }

  onPointer(e) {
    if (this.closed) return;
    notePeekPointer(this.props?.terminal, PEEK_BODY_ROLE, e, readZoom(herdr.settings?.()));
  }

  // The user turned the wheel over the scroll column: unpin above the end, re-pin at it.
  // Handle metrics are logical px; the event delta is window px, scaled by settings().zoom.
  onScrollWheel(e, _cx) {
    const handle = this.scrollHandle;
    if (this.closed || !handle) return;
    try {
      this.follow = followBottomOnScroll(this.follow, {
        ...this.scrollMetrics(handle),
        deltaY: Number(e?.delta?.y) || 0,
        zoom: readZoom(herdr.settings?.()),
      });
    } catch {}
  }

  scrollMetrics(handle) {
    return {
      offset: handle.offset(),
      contentSize: handle.content_size(),
      viewportSize: handle.viewport_size(),
    };
  }

  // Apply the follow-bottom rule for this render's content: first read where the handle sits
  // (a scrollbar drag moves it without a wheel event), then, while pinned, a change scrolls the
  // column's end marker (child 1) into view, and once more after the text has settled.
  syncFollowBottom(contentKey, cx) {
    const handle = this.scrollHandle;
    if (this.closed || !handle) return;
    try {
      this.follow = followBottomOnMetrics(this.follow, this.scrollMetrics(handle));
    } catch {}
    const step = followBottomOnContent(this.follow, contentKey);
    this.follow = step.state;
    const settle = this.followSettlePending;
    this.followSettlePending = false;
    if (!step.scrollToEnd && !(settle && this.follow.pinned)) return;
    try {
      handle.scroll_to_item(1);
    } catch {}
    if (settle && !step.scrollToEnd) this.follow = followBottomSettled(this.follow);
    if (!step.scrollToEnd || herdr.checking?.() || !herdr.window()) return;
    const token = ++this.followSettleToken;
    cx.timer.after(FOLLOW_SETTLE_MS, (tcx) => {
      if (this.closed || token !== this.followSettleToken) return;
      this.followSettlePending = true;
      tcx.notify();
    });
  }

  render(props, snapshot, t, cx, extras = {}) {
    // A same-key reopen may hand this view new props instead of a new body: size from those.
    if (props && props.resizedAt !== this.props?.resizedAt) this.resizeRequested = false;
    this.props = props ?? this.props;
    let herdrVm = resolvePeekBodyViewModel(this.props, snapshot);
    if (herdrVm.needsTailRead && extras?.tailReader) {
      const win = herdr.window();
      const syncResult = extras.tailReader.tryReadSync?.(herdrVm, {
        checking: Boolean(herdr.checking?.()),
        hasWindow: Boolean(win),
        visible: win?.visible !== false,
      });
      if (syncResult === true) {
        herdrVm = resolvePeekBodyViewModel(this.props, {
          ...snapshot,
          tailTextByKey: extras.tailReader.snapshot?.() ?? snapshot?.tailTextByKey ?? null,
        });
      } else if (syncResult === null) {
        extras.onEnsureTail?.(herdrVm, cx);
      }
    }
    if (herdrVm.status !== this.herdrStatus) {
      // First render and every status change: read now (a fresh block needs its menu).
      this.herdrStatus = herdrVm.status;
      cx.spawn(async (scx) => this.pull(scx));
    }
    const tr = createTranslator(snapshot?.locale);
    const status = reconcileFeedStatus(herdrVm.status, this.feed?.state);
    const vm =
      status === herdrVm.status
        ? herdrVm
        : {
            ...herdrVm,
            status,
            blockedKindLabel: status === "blocked" ? tr("peek.status.blocked") : null,
            blockedMessage: status === "blocked" ? herdrVm.blockedMessage : null,
          };
    this.lastStatus = vm.status;
    this.lastVm = vm;
    this.shareStatus(status === herdrVm.status ? null : status);
    this.syncTick(cx);
    const feedState = this.feed?.state ?? EMPTY_FEED;
    this.syncFollowBottom(
      peekContentKey({ status: vm.status, feed: feedState, loading: this.loading, error: this.error }),
      cx,
    );

    const placeholder =
      vm.status === "ended"
        ? tr("toast.detail.sessionExited")
        : vm.status === "blocked"
          ? tr("peek.body.placeholder.blocked")
          : vm.status === "working"
            ? tr("peek.body.placeholder.working")
            : tr("peek.body.placeholder.reply");

    return renderPeekBody(
      vm,
      feedState,
      t,
      {
        key: vm.overlayId || vm.terminal || "peek",
        input: this.input,
        hasText: this.hasText,
        inputFocused: this.inputFocused,
        sending: this.sending,
        error: this.error,
        loading: this.loading,
        placeholder,
        monoFont: herdr.settings?.()?.font_family ?? "JetBrains Mono",
        focusHandle: this.focusHandle,
        scrollHandle: this.scrollHandle,
        labels: {
          approve: tr("peek.body.approve"),
          reject: tr("peek.body.reject"),
          working: tr("peek.body.working"),
          loading: tr("peek.body.loading"),
          empty: tr("peek.body.empty"),
          ended: tr("toast.detail.sessionExited"),
          sendTooltip: tr("peek.body.sendTooltip"),
          errorBanner: tr("peek.error.unreachable"),
          focusAction: tr("peek.error.focus"),
        },
      },
      {
        onCommand: (command, ccx) => this.pick(command, ccx),
        onSubmit: (scx) => this.submit(scx),
        onFocusInput: () => this.input?.focus?.(),
        onFocus: () => this.focusSession(),
        onClose: () => this.closeOverlayWindow(),
        onKey: (e, kcx) => this.onKey(e, kcx),
        onScrollWheel: (e, wcx) => this.onScrollWheel(e, wcx),
        onPointer: (e) => this.onPointer(e),
      },
    );
  }
}
