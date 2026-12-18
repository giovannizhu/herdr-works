// Agy Auto Resume Herdr mod: thin, calm multi-machine control panel that runs
// standalone (dialog / tab / right panel) and embedded inline inside Arbor
// Settings (`props().embedded === true`). Never auto-pops or auto-installs on startup.

import { View, div } from "gpui-kit";
import { ScrollHandle, Scrollbar, v_flex } from "gpui-base";
import * as herdr from "herdr";
import {
  COUNTDOWN_TICK_MS,
  createAutoResumeController,
  shouldPollStatus,
  shouldTickCountdown,
} from "./core/controller.js";
import {
  projectHostCard,
  projectPanelShell,
  pruneManualExpanded,
  summarizeHosts,
} from "./core/host-projection.js";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import { SPACE, TYPE } from "./core/scale.js";
import {
  renderEmbeddedToolbar,
  renderHostCard,
  renderStandaloneHeader,
} from "./host-card.js";

const POLL_CHECK_INTERVAL_MS = 5_000;
const COPY_RESET_MS = 1_800;

function readMonoFont() {
  try {
    const family = herdr.settings?.()?.font_family;
    return typeof family === "string" && family.trim() ? family.trim() : "JetBrains Mono";
  } catch {
    return "JetBrains Mono";
  }
}

export default class AgyAutoResume extends View {
  init(_props, cx) {
    this.closed = false;
    this.liveRuntimeStarted = false;
    this.copiedId = null;
    this.copyToken = 0;
    this.copyTimer = null;
    this.manualExpanded = new Set();
    this.scrollHandle = ScrollHandle.new();
    this.focusHandle = cx?.focus_handle ? cx.focus_handle() : null;
    this.tasks = [];
    this.actionTasks = new Set();

    this.controller = createAutoResumeController({
      exec: (cmd, args, opts) => herdr.exec(cmd, args, opts),
      readTextFile: (path, opts) => herdr.readTextFile?.(path, opts) ?? Promise.resolve(null),
      appHome: () => herdr.appHome?.() ?? "",
      machines: () => herdr.machines?.() ?? [],
      home: () => herdr.home?.() ?? "",
      props: () => herdr.props?.() ?? {},
      platform: () => herdr.window?.()?.platform ?? "",
      wsl: () => {
        try {
          return Boolean(herdr.settings?.()?.wsl);
        } catch {
          return false;
        }
      },
      now: () => Date.now(),
    });

    this.startLiveRuntime(cx);
  }

  // Check-safe & cold-start-safe live runtime startup; invoked from both
  // init() and render() so cold starts before window attach recover cleanly.
  startLiveRuntime(cx) {
    if (this.liveRuntimeStarted || this.closed) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.liveRuntimeStarted = true;

    const shell = projectPanelShell(herdr.props?.() ?? {});
    if (shell.canEscapeClose) {
      try {
        this.focusHandle?.focus?.();
      } catch {}
    }

    this.triggerRefresh(cx, { deferNotify: true });

    // 1-second live countdown tick; checks parsed domain state without re-parsing JSON.
    const countdownTask = cx.timer.every(COUNTDOWN_TICK_MS, (tickCx) => {
      if (this.closed) return;
      const state = this.controller.getState();
      if (shouldTickCountdown({ window: herdr.window?.(), hosts: state.hosts })) {
        tickCx.notify();
      }
    });
    if (countdownTask) this.tasks.push(countdownTask);

    // Periodic status reconciliation; pauses while window is hidden or busy.
    const pollTask = cx.timer.every(POLL_CHECK_INTERVAL_MS, (tickCx) => {
      if (this.closed) return;
      const state = this.controller.getState();
      if (
        shouldPollStatus({
          window: herdr.window?.(),
          refreshing: state.refreshing,
          lastRefreshAt: state.lastRefreshAt,
          now: Date.now(),
        })
      ) {
        this.triggerRefresh(tickCx);
      }
    });
    if (pollTask) this.tasks.push(pollTask);

    // Listen for optional mod commands (e.g. agy-auto-resume.refresh).
    const cmdTask = cx.spawn(async (cmdCx) => {
      try {
        for (;;) {
          const cmd = await herdr.nextCommand();
          if (this.closed) return;
          if (cmd === "refresh") {
            this.triggerRefresh(cmdCx);
          } else if (cmd === "focus") {
            try {
              this.focusHandle?.focus?.();
            } catch {}
          }
          cmdCx.notify();
        }
      } catch {
        // Exit cleanly if the command channel closes during panel teardown.
      }
    });
    if (cmdTask) this.tasks.push(cmdTask);
  }

  runAction(cx, fn) {
    if (this.closed) return;
    let task = null;
    let settled = false;
    task = cx.spawn(async (asyncCx) => {
      try {
        await fn({
          onProgress: () => {
            if (!this.closed) asyncCx.notify();
          },
        });
      } catch {
        // Host errors are surfaced on domain state; guard background action tasks
        // against unhandled rejections during teardown or transient host failures.
      } finally {
        settled = true;
        if (task) this.actionTasks.delete(task);
        if (!this.closed) asyncCx.notify();
      }
    });
    if (task && !settled) {
      this.actionTasks.add(task);
    }
  }

  triggerRefresh(cx, { deferNotify = false } = {}) {
    if (this.closed) return;
    this.controller.syncMachines();
    this.runAction(cx, (opts) => this.controller.refresh(opts));
    if (!deferNotify) cx.notify();
  }

  triggerHostAction(action, machineKey, cx) {
    this.runAction(cx, (opts) => this.controller.runHostAction(action, machineKey, opts));
  }

  triggerToggle(machineKey, nextEnabled, cx) {
    this.runAction(cx, (opts) => this.controller.toggleHost(machineKey, nextEnabled, opts));
  }

  triggerCancel(machineKey, terminalId, cx) {
    this.runAction(cx, (opts) => this.controller.cancelIncident(machineKey, terminalId, opts));
  }

  toggleManual(machineKey, cx) {
    if (this.closed) return;
    if (this.manualExpanded.has(machineKey)) {
      this.manualExpanded.delete(machineKey);
    } else {
      this.manualExpanded.add(machineKey);
    }
    cx.notify();
  }

  dismissError(machineKey, cx) {
    if (this.closed) return;
    this.controller.clearActionError(machineKey);
    cx.notify();
  }

  cancelCopyTimer() {
    if (!this.copyTimer) return;
    try {
      this.copyTimer.cancel?.();
    } catch {}
    this.copyTimer = null;
  }

  copyCommand(id, text, cx) {
    if (this.closed) return;
    cx.write_to_clipboard(text);
    this.copiedId = id;
    const token = ++this.copyToken;
    this.cancelCopyTimer();
    cx.notify();
    this.copyTimer = cx.timer.after(COPY_RESET_MS, (timerCx) => {
      if (this.closed || this.copyToken !== token) return;
      this.copyTimer = null;
      this.copiedId = null;
      timerCx.notify();
    });
  }

  closeSelf() {
    const overlayId = herdr.props?.()?.overlay;
    if (overlayId) {
      herdr.closeOverlay(overlayId);
    }
  }

  async close(_cx) {
    this.closed = true;
    this.cancelCopyTimer();
    for (const task of this.actionTasks) {
      try {
        task?.cancel?.();
      } catch {}
    }
    this.actionTasks.clear();
    for (const task of this.tasks) {
      try {
        task?.cancel?.();
      } catch {}
    }
    this.tasks = [];
    try {
      this.scrollHandle?.release?.();
    } catch {}
    try {
      this.focusHandle?.release?.();
    } catch {}
  }

  render(cx) {
    if (!this.liveRuntimeStarted && !herdr.checking?.() && herdr.window()) {
      this.startLiveRuntime(cx);
    } else if (this.liveRuntimeStarted && !this.closed && this.controller.syncMachines()) {
      this.triggerRefresh(cx, { deferNotify: true });
    }

    const t = herdr.theme();
    // Read Arbor's Display Language every pass so a locale switch re-renders live.
    const tr = createTranslator(readSharedLocale(herdr));
    const { hosts, refreshing } = this.controller.getState();
    pruneManualExpanded(this.manualExpanded, hosts);
    const shell = projectPanelShell(herdr.props?.() ?? {});
    const nowMs = Date.now();
    const cards = hosts.map((host) => projectHostCard(host, { nowMs, tr }));
    const monoFont = readMonoFont();

    const actions = {
      tr,
      monoFont,
      copiedId: this.copiedId,
      manualExpanded: this.manualExpanded,
      onToggle: (key, nextEnabled, clickCx) => this.triggerToggle(key, nextEnabled, clickCx),
      onCancel: (key, terminalId, clickCx) => this.triggerCancel(key, terminalId, clickCx),
      onHostAction: (action, key, clickCx) => this.triggerHostAction(action, key, clickCx),
      onCopy: (id, text, clickCx) => this.copyCommand(id, text, clickCx),
      onToggleManual: (key, clickCx) => this.toggleManual(key, clickCx),
      onDismissError: (key, clickCx) => this.dismissError(key, clickCx),
    };

    return v_flex()
      .id("agy-auto-resume-root")
      .size_full()
      .min_h(0)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(TYPE.md)
      .when(shell.showOuterChrome, (el) =>
        el.rounded(10).overflow_hidden().border(1).border_color(t.border),
      )
      .when(Boolean(this.focusHandle) && shell.canEscapeClose, (el) =>
        el.track_focus(this.focusHandle).on_key_down((e, keyCx) => {
          if (String(e?.key ?? "").toLowerCase() === "escape") {
            keyCx.stop_propagation();
            this.closeSelf();
          }
        }),
      )
      .when(shell.showHeader, (el) =>
        el.child(
          renderStandaloneHeader(t, {
            tr,
            refreshing,
            showClose: shell.showClose,
            onRefresh: (clickCx) => this.triggerRefresh(clickCx),
            onClose: () => this.closeSelf(),
          }),
        ),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("agy-auto-resume-body")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .track_scroll(this.scrollHandle)
              .child(
                v_flex()
                  .w_full()
                  .flex_none()
                  .px(SPACE.s8)
                  .py(SPACE.s6)
                  .gap(SPACE.s6)
                  .when(shell.embedded, (el) =>
                    el.child(
                      renderEmbeddedToolbar(t, {
                        tr,
                        summary: summarizeHosts(hosts, tr),
                        refreshing,
                        onRefresh: (clickCx) => this.triggerRefresh(clickCx),
                      }),
                    ),
                  )
                  .children(cards.map((card) => renderHostCard(t, card, actions))),
              ),
          )
          .child(Scrollbar.vertical("agy-auto-resume-body").mode("always").absolute().inset_0()),
      );
  }
}
