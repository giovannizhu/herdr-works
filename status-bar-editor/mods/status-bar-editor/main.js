// Status Bar Editor — Thin Native GPUI Workbench Adapter (<= 800 lines).
// Owns only GPUI handles, cold-start/visibility lifecycle, keybindings, Herdr wiring,
// the one-way Shell Runtime Port, and rendering; all shell state/orchestration lives in core/workbench-shell.js.

import { View } from "gpui-kit";
import { h_flex, v_flex, InputState, ScrollHandle } from "gpui-base";
import * as herdr from "herdr";

import { SEGMENT_TEXT_OPTION_SPECS } from "./core/capabilities.js";
import { WorkbenchController } from "./core/controller.js";
import { createDragLayoutSession } from "./core/drag-layout.js";
import { createTranslator, readSharedLocale } from "./core/i18n.js";
import { isEmbeddedSettingsMode } from "./core/settings-entry.js";
import { createWorkbenchShell } from "./core/workbench-shell.js";
import {
  createHostPorts,
  createLocalStoragePorts,
  listMachines,
  listSpaces,
} from "./host-ports.js";
import { renderHeader } from "./header-view.js";
import { renderPreviewStage } from "./preview-view.js";
import { renderSegmentPalette } from "./palette-view.js";
import { renderDragGhost, renderRowCanvas } from "./canvas-view.js";
import { renderCodexWorkbench } from "./codex-view.js";
import { renderInspector } from "./inspector-view.js";
import { renderApplyModal } from "./apply-modal.js";
import { renderSnapshotsDrawer } from "./snapshots-drawer.js";
import { renderEmbeddedSettings } from "./settings-entry-view.js";
import {
  SBE_OVERLAY_ACTIONS,
  SBE_ROOT_KEY_CONTEXT,
  overlayKeyBindings,
  renderNoticeBar,
} from "./ui-helpers.js";

let overlayKeysBound = false;

export default class StatusBarEditorView extends View {
  init(initProps, cx) {
    this.initProps = initProps || {};
    const liveProps = herdr.props?.() || null;
    this.isEmbeddedSettings = isEmbeddedSettingsMode(this.initProps, liveProps);
    this.closed = false;
    this.liveRuntimeStarted = false;

    this.dragSession = createDragLayoutSession();
    this.settingsEntryScroll = ScrollHandle.new();
    this._inputByKey = new Map();

    if (!this.isEmbeddedSettings) {
      if (!overlayKeysBound && typeof cx?.bind_keys === "function") {
        try {
          const bound = cx.bind_keys(overlayKeyBindings());
          overlayKeysBound = bound === undefined || bound > 0;
        } catch {
          // Check mode or environments without keymap registration
        }
      }

      this.focusHandle = cx.focus_handle();
      this.modalFocusHandle = cx.focus_handle();
      this.drawerFocusHandle = cx.focus_handle();

      this.paletteScroll = ScrollHandle.new();
      this.canvasScroll = ScrollHandle.new();
      this.codexPickerScroll = ScrollHandle.new();
      this.codexQueueScroll = ScrollHandle.new();
      this.inspectorScroll = ScrollHandle.new();
      this.diffScroll = ScrollHandle.new();
      this.drawerScroll = ScrollHandle.new();
      this.machineScroll = ScrollHandle.new();
      this.presetsScroll = ScrollHandle.new();
      this.realTestDetailsScroll = ScrollHandle.new();

      // Input placeholders are fixed at creation, so they follow the locale at open time.
      const tr = createTranslator(readSharedLocale(herdr));
      this.prefixInput = InputState.new({ placeholder: tr("input.prefix.placeholder") });
      this.segmentOptionInputs = {};
      for (const optSpec of SEGMENT_TEXT_OPTION_SPECS) {
        this.segmentOptionInputs[optSpec.inputKey] = InputState.new({
          placeholder: tr(optSpec.placeholderKey),
        });
      }
      this.splitDividerCharInput = InputState.new({ placeholder: "─" });
      this.snapshotNameInput = InputState.new({ placeholder: tr("input.snapshotName.placeholder") });
      this.snapshotNoteInput = InputState.new({ placeholder: tr("input.snapshotNote.placeholder") });

      this._inputByKey.set("prefix", this.prefixInput);
      for (const [key, input] of Object.entries(this.segmentOptionInputs)) {
        this._inputByKey.set(key, input);
      }
      this._inputByKey.set("splitDividerChar", this.splitDividerCharInput);
      this._inputByKey.set("snapshotName", this.snapshotNameInput);
      this._inputByKey.set("snapshotNote", this.snapshotNoteInput);
    }

    const localStoragePorts = createLocalStoragePorts();
    this.controller = new WorkbenchController({
      ports: localStoragePorts,
      localStoragePorts,
      createTargetPorts: (machine) => createHostPorts({ machine }),
      listMachines: () => listMachines(),
    });

    this.shell = createWorkbenchShell({
      controller: this.controller,
      dragSession: this.dragSession,
      launchProps: { ...this.initProps, ...(liveProps || {}) },
      isEmbeddedSettings: this.isEmbeddedSettings,
      runtime: this._createShellRuntimePort(),
    });

    if (!this.isEmbeddedSettings) {
      for (const [key, input] of this._inputByKey.entries()) {
        input.on("focus", () => this.shell.handleInputFocus(key));
        input.on("blur", () => this.shell.handleInputBlur(key));
        input.on("change", (_ev, eventCx) => this.shell.handleInputChange(key, eventCx));
      }
      this.snapshotNameInput.on("submit", (_ev, eventCx) =>
        this.shell.handleInputSubmit("snapshotName", eventCx)
      );
      this.shell.syncInputsFromSelection();
    }

    this.startLiveRuntime(cx);
  }

  _createShellRuntimePort() {
    return {
      isClosed: () => this.closed,
      getZoom: () => this.getZoom(),
      notify: (cx) => cx?.notify?.(),
      spawn: (cx, fn) => cx?.spawn?.(fn),
      scheduleAfter: (cx, ms, cb) => cx?.timer?.after?.(ms, cb),
      focusTarget: (target) => {
        if (target === "modal") {
          this.modalFocusHandle?.focus?.();
        } else if (target === "drawer") {
          this.drawerFocusHandle?.focus?.();
        } else {
          this.focusHandle?.focus?.();
        }
      },
      blurInput: (key) => {
        this._inputByKey?.get(key)?.blur?.();
      },
      readInput: (key) => this._inputByKey?.get(key)?.value?.() ?? "",
      writeInput: (key, value) => {
        this._inputByKey?.get(key)?.set_value?.(value);
      },
      writeClipboard: (cx, text) => {
        cx?.write_to_clipboard?.(text);
      },
      showToast: ({ title, body, level }) => {
        const tr = createTranslator(readSharedLocale(herdr));
        herdr.notify({ title: tr.msg(title), body: tr.msg(body), level });
      },
      closeOverlay: () => {
        const overlayId = this.getOverlayId();
        if (!overlayId) return false;
        herdr.closeOverlay?.(overlayId);
        return true;
      },
    };
  }

  getZoom() {
    const z = Number(herdr.settings?.()?.zoom);
    return Number.isFinite(z) && z > 0 ? z : 1;
  }

  getOverlayId() {
    return herdr.props?.()?.overlay || this.initProps?.overlay || null;
  }

  startLiveRuntime(cx) {
    if (this.liveRuntimeStarted || this.closed) return;
    if (herdr.checking?.() || !herdr.window()) return;
    this.liveRuntimeStarted = true;

    if (!this.isEmbeddedSettings && this.getOverlayId()) {
      this.focusHandle?.focus?.();
    }

    this.shell.startHydration(cx, {
      spaces: listSpaces(),
      rawMachines: herdr.machines?.(),
    });

    if (!this.isEmbeddedSettings) {
      cx.spawn(async (cx) => {
        try {
          for (;;) {
            const cmd = await herdr.nextCommand();
            if (this.closed || !cmd) break;
            this.shell.handleCommand(cmd, cx);
            cx.notify();
          }
        } catch {
          // Command stream closed during teardown
        }
      });
    }
  }

  async close(_cx) {
    this.closed = true;
    this.shell?.dispose?.();
    for (const input of this._inputByKey?.values?.() || []) {
      input?.release?.();
    }
    this.paletteScroll?.release?.();
    this.canvasScroll?.release?.();
    this.codexPickerScroll?.release?.();
    this.codexQueueScroll?.release?.();
    this.inspectorScroll?.release?.();
    this.diffScroll?.release?.();
    this.drawerScroll?.release?.();
    this.machineScroll?.release?.();
    this.presetsScroll?.release?.();
    this.realTestDetailsScroll?.release?.();
    this.settingsEntryScroll?.release?.();
    this.modalFocusHandle?.release?.();
    this.drawerFocusHandle?.release?.();
    this.focusHandle?.release?.();
  }

  render(cx) {
    if (!this.liveRuntimeStarted && !herdr.checking?.() && herdr.window()) {
      this.startLiveRuntime(cx);
    }

    if (this.liveRuntimeStarted && !this.closed && !herdr.checking?.()) {
      this.shell.syncLiveMachines(herdr.machines?.(), cx);
    }

    const t = herdr.theme();
    const tr = createTranslator(readSharedLocale(herdr));
    const monoFont = String(herdr.settings()?.font_family || "JetBrains Mono");
    const homeDir = this.controller.ports?.home?.() || "";
    const shell = this.shell;
    const overlayId = this.getOverlayId();

    if (this.isEmbeddedSettings) {
      return renderEmbeddedSettings({
        controller: this.controller,
        t,
        tr,
        monoFont,
        homeDir,
        overlayId,
        scrollHandle: this.settingsEntryScroll,
        actions: shell,
        host: herdr,
      });
    }

    const notice = this.controller.notice;
    const previewProjection = this.controller.getPreviewProjection();
    const isDraggingSeg = this.dragSession.isDraggingSegment;
    const isResizingWidth = this.dragSession.isResizingWidth;

    return v_flex()
      .id("status-bar-editor-root")
      .size_full()
      .min_h(0)
      .relative()
      .bg(t.canvas)
      .text_color(t.foreground)
      .when(isDraggingSeg, (el) => el.cursor_grabbing())
      .when(isResizingWidth, (el) => el.cursor_ew_resize())
      .key_context(SBE_ROOT_KEY_CONTEXT)
      .track_focus(this.focusHandle)
      .on_action(SBE_OVERLAY_ACTIONS.escapeRoot, (_e, eventCx) => {
        if (shell.handleEscape(eventCx)) {
          eventCx.stop_propagation?.();
        }
      })
      .on_key_down((e, eventCx) => {
        if (overlayKeysBound && String(e?.key || "").toLowerCase() === "escape") {
          return;
        }
        if (shell.handleKeyDown(e, eventCx)) {
          eventCx.stop_propagation();
        }
      })
      .on_mouse_move((e) => shell.recordRootBounds(e?.bounds))
      .on_mouse_down("left", (e) => shell.recordRootBounds(e?.bounds))
      .on_mouse_down("right", (_e, eventCx) => shell.cancelActiveDrags(eventCx))
      .on_window_mouse_move((e, eventCx) => shell.handleWindowMouseMove(e, eventCx))
      .on_window_mouse_up("left", (e, eventCx) => shell.handleWindowMouseUpLeft(e, eventCx))
      .child(
        renderHeader({
          controller: this.controller,
          t,
          tr,
          monoFont,
          machineMenuOpen: shell.machineMenuOpen,
          presetsMenuOpen: shell.presetsMenuOpen,
          machineScroll: this.machineScroll,
          presetsScroll: this.presetsScroll,
          overlayId,
          actions: shell,
        })
      )
      .when(Boolean(notice), (el) =>
        el.child(
          renderNoticeBar({
            t,
            tr,
            notice,
            onDismiss: (eventCx) => shell.dismissNotice(eventCx),
          })
        )
      )
      .child(
        renderPreviewStage({
          controller: this.controller,
          previewProjection,
          t,
          tr,
          monoFont,
          stageLogicalW: this.dragSession.previewStageLogicalW,
          widthDragging: isResizingWidth,
          realTestDetailsOpen: shell.realTestDetailsOpen,
          detailsScroll: this.realTestDetailsScroll,
          actions: shell,
        })
      )
      .child(
        h_flex()
          .id("status-bar-editor-body")
          .w_full()
          .flex_1()
          .min_h(0)
          .on_window_mouse_up("right", (_e, eventCx) => shell.cancelActiveDrags(eventCx))
          .when(this.controller.activeTab === "codex", (el) =>
            el.child(
              renderCodexWorkbench({
                controller: this.controller,
                projection: previewProjection,
                t,
                tr,
                monoFont,
                pickerScroll: this.codexPickerScroll,
                queueScroll: this.codexQueueScroll,
                copiedLoginCmd: shell.copiedLoginCmd,
                actions: shell,
              })
            )
          )
          .when(this.controller.activeTab !== "codex", (el) =>
            el
              .child(
                renderSegmentPalette({
                  controller: this.controller,
                  projection: previewProjection,
                  t,
                  tr,
                  monoFont,
                  scrollHandle: this.paletteScroll,
                  hoveredPaletteType: this.dragSession.hoveredPaletteType,
                  segmentDrag: this.dragSession.segmentDrag,
                  actions: shell,
                })
              )
              .child(
                renderRowCanvas({
                  controller: this.controller,
                  t,
                  tr,
                  monoFont,
                  scrollHandle: this.canvasScroll,
                  hoveredChipId: this.dragSession.hoveredChipId,
                  segmentDrag: this.dragSession.segmentDrag,
                  copiedLoginCmd: shell.copiedLoginCmd,
                  actions: shell,
                })
              )
          )
          .child(
            renderInspector({
              controller: this.controller,
              t,
              tr,
              monoFont,
              inspectorTab: shell.inspectorTab,
              scrollHandle: this.inspectorScroll,
              prefixInput: this.prefixInput,
              segmentOptionInputs: this.segmentOptionInputs,
              splitDividerCharInput: this.splitDividerCharInput,
              actions: shell,
            })
          )
      )
      .when(isDraggingSeg, (el) =>
        el.child(
          renderDragGhost({
            segmentDrag: this.dragSession.segmentDrag,
            rootBounds: this.dragSession.rootBounds,
            t,
            tr,
            monoFont,
          })
        )
      )
      .when(Boolean(this.controller.snapshotsDrawerOpen), (el) =>
        el.child(
          renderSnapshotsDrawer({
            controller: this.controller,
            t,
            tr,
            drawerScroll: this.drawerScroll,
            overlayFocusHandle: this.drawerFocusHandle,
            snapshotNameInput: this.snapshotNameInput,
            snapshotNoteInput: this.snapshotNoteInput,
            actions: shell,
          })
        )
      )
      .when(Boolean(this.controller.applyModal), (el) =>
        el.child(
          renderApplyModal({
            modal: this.controller.applyModal,
            descriptors: this.controller.getTargetDescriptors(),
            inspections: this.controller.inspections,
            activeMachineDescriptor: this.controller.getActiveMachineDescriptor(),
            machineStatus: this.controller.machineStatus,
            homeDir,
            overlayFocusHandle: this.modalFocusHandle,
            t,
            tr,
            monoFont,
            diffScroll: this.diffScroll,
            actions: shell,
          })
        )
      );
  }
}
