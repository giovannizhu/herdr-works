// GPUI-free Workbench Shell owning ephemeral UI state, menu mutual exclusion,
// Escape priority cascade, arrow-key Segment nudging, text-input synchronization,
// command routing, post-hydration launchProps replay, coalesced Target Host reconnect,
// modal/drawer/Snapshot/Real Test async choreography, and Drag Layout coordination.

import { SEGMENT_TEXT_OPTION_SPECS } from "./capabilities.js";
import { DEFAULT_PREVIEW_COLUMNS } from "./drag-layout.js";
import { msg } from "./i18n.js";
import { normalizeLaunchProps, resolveLaunchMachine } from "./settings-entry.js";

const SEGMENT_TEXT_OPTION_BY_INPUT_KEY = new Map(
  SEGMENT_TEXT_OPTION_SPECS.map((optSpec) => [optSpec.inputKey, optSpec])
);

function computeMachinesSignature(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return "";
  return raw.map((m) => `${m?.name ?? ""}:${m?.layout ?? ""}`).sort().join("|");
}

function normalizeRuntime(runtime) {
  const rt = runtime && typeof runtime === "object" ? runtime : {};
  return {
    isClosed: typeof rt.isClosed === "function" ? () => Boolean(rt.isClosed()) : () => false,
    getZoom:
      typeof rt.getZoom === "function"
        ? () => {
            const z = Number(rt.getZoom());
            return Number.isFinite(z) && z > 0 ? z : 1;
          }
        : () => 1,
    notify: typeof rt.notify === "function" ? (cx) => rt.notify(cx) : () => {},
    spawn: typeof rt.spawn === "function" ? (cx, fn) => rt.spawn(cx, fn) : () => {},
    scheduleAfter:
      typeof rt.scheduleAfter === "function" ? (cx, ms, cb) => rt.scheduleAfter(cx, ms, cb) : () => null,
    focusTarget: typeof rt.focusTarget === "function" ? (target) => rt.focusTarget(target) : () => {},
    blurInput: typeof rt.blurInput === "function" ? (key) => rt.blurInput(key) : () => {},
    readInput: typeof rt.readInput === "function" ? (key) => String(rt.readInput(key) ?? "") : () => "",
    writeInput: typeof rt.writeInput === "function" ? (key, val) => rt.writeInput(key, val) : () => {},
    writeClipboard:
      typeof rt.writeClipboard === "function" ? (cx, text) => rt.writeClipboard(cx, text) : () => {},
    showToast: typeof rt.showToast === "function" ? (toast) => rt.showToast(toast) : () => {},
    closeOverlay: typeof rt.closeOverlay === "function" ? () => Boolean(rt.closeOverlay()) : () => false,
  };
}

function invokeCancel(handle) {
  if (typeof handle === "function") {
    handle();
  } else if (handle && typeof handle.cancel === "function") {
    handle.cancel();
  }
}

class WorkbenchShell {
  constructor({
    controller,
    dragSession,
    runtime,
    launchProps = null,
    isEmbeddedSettings = false,
  } = {}) {
    this.controller = controller;
    this.dragSession = dragSession;
    this._runtime = normalizeRuntime(runtime);
    this.launchProps = normalizeLaunchProps(launchProps);
    this.isEmbeddedSettings = Boolean(isEmbeddedSettings);

    this.inspectorTab = "segment";
    this.machineMenuOpen = false;
    this.presetsMenuOpen = false;
    this.realTestDetailsOpen = false;
    this.copiedLoginCmd = false;
    this.focusedInputKey = null;

    this._syncingInputs = false;
    this._lastMachinesSig = "";
    this._machinesRefreshPending = false;
    this._machinesRefreshQueued = false;
    this._realTestRerunToken = 0;
    this._cancelRealTestTimer = null;
    this._copyResetToken = 0;
    this._cancelCopyTimer = null;
  }

  _zoom() {
    return this._runtime.getZoom();
  }

  _activeRows() {
    return this.controller.getActiveProfile()?.rows || [];
  }

  _closePopovers() {
    this.machineMenuOpen = false;
    this.presetsMenuOpen = false;
    this.realTestDetailsOpen = false;
  }

  _focusInnerOverlay() {
    if (this.controller.applyModal) {
      this._runtime.focusTarget("modal");
    } else if (this.controller.snapshotsDrawerOpen) {
      this._runtime.focusTarget("drawer");
    }
  }

  _focusActiveSurface() {
    if (this.controller.applyModal) {
      this._runtime.focusTarget("modal");
    } else if (this.controller.snapshotsDrawerOpen) {
      this._runtime.focusTarget("drawer");
    } else {
      this._runtime.focusTarget("main");
    }
  }

  _restoreFocusAfterApplyModal() {
    if (this.controller.snapshotsDrawerOpen) {
      this._runtime.focusTarget("drawer");
    } else {
      this._runtime.focusTarget("main");
    }
  }

  _withSyncingInputs(fn) {
    this._syncingInputs = true;
    try {
      fn();
    } finally {
      this._syncingInputs = false;
    }
  }

  _runAsyncAction(fn, cx, { syncInputs = false, focusOverlay = false } = {}) {
    this._runtime.spawn(cx, async (spawnCx) => {
      try {
        await fn();
        if (!this._runtime.isClosed() && syncInputs) this.syncInputsFromSelection();
        if (!this._runtime.isClosed() && focusOverlay) this._focusInnerOverlay();
      } catch (err) {
        if (!this._runtime.isClosed()) {
          this.controller.setNotice("error", err?.i18n || err?.message || String(err));
        }
      }
      if (!this._runtime.isClosed()) {
        this._runtime.notify(spawnCx);
      }
    });
  }

  // ---- Lifecycle & hydration ----

  startHydration(cx, { spaces = [], rawMachines = null } = {}) {
    if (this._runtime.isClosed()) return;
    this._lastMachinesSig = computeMachinesSignature(rawMachines);
    const hydratePromise = this.controller.hydrateOnce((discovered) =>
      resolveLaunchMachine(this.launchProps, spaces, discovered)
    );
    this._runtime.spawn(cx, async (spawnCx) => {
      await hydratePromise;
      if (this._runtime.isClosed()) return;
      if (!this.isEmbeddedSettings) {
        if (this.launchProps.initialTab) {
          this.controller.setActiveTab(this.launchProps.initialTab);
        }
        this.syncInputsFromSelection();
        if (this.launchProps.initialAction === "apply" && this.controller.isTargetMachineReady()) {
          this.openApplyModal(spawnCx);
        } else if (this.launchProps.initialAction === "snapshots") {
          this.openSnapshotsDrawer(spawnCx);
        }
      }
      this._runtime.notify(spawnCx);
    });
  }

  dispose() {
    this.cancelPendingRealTestRerun();
    this._copyResetToken += 1;
    invokeCancel(this._cancelCopyTimer);
    this._cancelCopyTimer = null;
    this.dragSession?.cancelActiveDrags?.();
  }

  // ---- Live machines & coalesced reconnect ----

  syncLiveMachines(rawMachines, cx) {
    if (this._runtime.isClosed()) return false;
    const nextSig = computeMachinesSignature(rawMachines);
    if (nextSig === this._lastMachinesSig) return false;
    this._lastMachinesSig = nextSig;
    this.refreshMachines(cx);
    return true;
  }

  refreshMachines(cx) {
    if (this._runtime.isClosed()) return;
    if (this._machinesRefreshPending) {
      this._machinesRefreshQueued = true;
      return;
    }
    this._machinesRefreshPending = true;
    const wasReady = this.controller.isTargetMachineReady();
    const prevMachine = this.controller.activeMachine;
    this._runtime.spawn(cx, async (spawnCx) => {
      let shouldRequeue = false;
      try {
        await this.controller.refreshMachines();
        if (this._runtime.isClosed()) return;
        const activeDesc = this.controller.getActiveMachineDescriptor();
        if (
          prevMachine &&
          !wasReady &&
          this.controller.activeMachine === prevMachine &&
          activeDesc?.state === "connected"
        ) {
          await this.controller.switchMachine(prevMachine);
          if (!this._runtime.isClosed()) {
            this.syncInputsFromSelection();
          }
        }
      } catch (err) {
        if (!this._runtime.isClosed()) {
          this.controller.setNotice("error", err?.i18n || err?.message || String(err));
        }
      } finally {
        this._machinesRefreshPending = false;
        if (!this._runtime.isClosed() && this._machinesRefreshQueued) {
          this._machinesRefreshQueued = false;
          shouldRequeue = true;
        }
      }
      if (!this._runtime.isClosed()) {
        this._runtime.notify(spawnCx);
        if (shouldRequeue) {
          this.refreshMachines(spawnCx);
        }
      }
    });
  }

  selectMachine(machineId, cx) {
    this.cancelPendingRealTestRerun();
    this.machineMenuOpen = false;
    this.realTestDetailsOpen = false;
    this.dragSession.clearMeasuredBounds();
    this._runAsyncAction(() => this.controller.switchMachine(machineId), cx, { syncInputs: true });
    this._runtime.notify(cx);
  }

  // ---- Command routing & keyboard handling ----

  handleCommand(cmd, cx) {
    if (this._runtime.isClosed()) return false;
    if (cmd === "focus") {
      this._focusActiveSurface();
      return true;
    }
    if (cmd === "apply") {
      this.openApplyModal(cx, { awaitHydration: true });
      return true;
    }
    if (cmd === "snapshots") {
      this.openSnapshotsDrawer(cx, { awaitHydration: true });
      return true;
    }
    return false;
  }

  _blurFocusedInput(inputKey, cx) {
    this.focusedInputKey = null;
    if (inputKey) {
      this._runtime.blurInput(inputKey);
    }
    this._runtime.focusTarget("main");
    this._runtime.notify(cx);
    return true;
  }

  handleEscape(cx) {
    if (this.cancelActiveDrags(cx)) {
      return true;
    }
    if (this.controller.applyModal) {
      this.closeApplyModal(cx);
      return true;
    }
    if (this.controller.snapshotsDrawerOpen) {
      this.closeSnapshotsDrawer(cx);
      return true;
    }
    if (this.machineMenuOpen || this.presetsMenuOpen || this.realTestDetailsOpen) {
      this._closePopovers();
      if (!this.focusedInputKey) {
        this._runtime.focusTarget("main");
      }
      this._runtime.notify(cx);
      return true;
    }
    if (this.focusedInputKey) {
      return this._blurFocusedInput(this.focusedInputKey, cx);
    }
    return this._runtime.closeOverlay();
  }

  handleInputEscape(inputKey, cx) {
    if (this.cancelActiveDrags(cx)) {
      return true;
    }
    if (this.controller.applyModal) {
      this.closeApplyModal(cx);
      return true;
    }
    if (this.controller.snapshotsDrawerOpen) {
      this.closeSnapshotsDrawer(cx);
      return true;
    }
    if (this.machineMenuOpen || this.presetsMenuOpen || this.realTestDetailsOpen) {
      this._closePopovers();
      this._runtime.notify(cx);
      return true;
    }
    return this._blurFocusedInput(this.focusedInputKey || inputKey, cx);
  }

  handleKeyDown(e, cx) {
    const key = String(e?.key || "").toLowerCase();
    if (key === "escape") {
      return this.handleEscape(cx);
    }

    if (
      this.controller.applyModal ||
      this.controller.snapshotsDrawerOpen ||
      this.machineMenuOpen ||
      this.presetsMenuOpen ||
      this.realTestDetailsOpen
    ) {
      return false;
    }
    if (this.focusedInputKey || this.controller.activeTab === "codex") {
      return false;
    }

    const found = this.controller.findSelectedSegment();
    if (!found) return false;

    let handled = false;
    if (key === "arrowleft" || key === "left") {
      handled = this.controller.moveSegment(found.rowIndex, found.side, found.segment.id, -1);
    } else if (key === "arrowright" || key === "right") {
      handled = this.controller.moveSegment(found.rowIndex, found.side, found.segment.id, 1);
    } else if (key === "arrowup" || key === "up") {
      handled = this.controller.moveSegmentRow(found.rowIndex, found.side, found.segment.id, -1);
    } else if (key === "arrowdown" || key === "down") {
      handled = this.controller.moveSegmentRow(found.rowIndex, found.side, found.segment.id, 1);
    }
    if (handled) {
      this.dragSession.clearMeasuredBounds();
      this._runtime.notify(cx);
      return true;
    }
    return false;
  }

  // ---- Input lifecycle & selection synchronization ----

  handleInputFocus(key) {
    this.focusedInputKey = key;
  }

  handleInputBlur(key) {
    if (this.focusedInputKey === key) {
      this.focusedInputKey = null;
    }
  }

  syncInputsFromSelection() {
    if (this.isEmbeddedSettings) return;
    const found = this.controller.findSelectedSegment();
    const profile = this.controller.getActiveProfile();
    this._withSyncingInputs(() => {
      this._runtime.writeInput("prefix", found?.segment?.prefix ?? "");
      for (const optSpec of SEGMENT_TEXT_OPTION_SPECS) {
        const matches = found?.segment?.type === optSpec.segmentType;
        this._runtime.writeInput(
          optSpec.inputKey,
          matches ? String(found.segment.options?.[optSpec.optionKey] ?? optSpec.default) : ""
        );
      }
      this._runtime.writeInput("splitDividerChar", String(profile?.splitDividerChar ?? "─"));
    });
  }

  handleInputChange(key, cx) {
    if (this._syncingInputs) return;
    if (key === "prefix") {
      const found = this.controller.findSelectedSegment();
      if (!found) return;
      const nextVal = this._runtime.readInput("prefix");
      if ((found.segment.prefix ?? "") === nextVal) return;
      this.controller.updateSegment(found.rowIndex, found.segment.id, { prefix: nextVal });
      this._runtime.notify(cx);
      return;
    }

    const optSpec = SEGMENT_TEXT_OPTION_BY_INPUT_KEY.get(key);
    if (optSpec) {
      const found = this.controller.findSelectedSegment();
      if (!found || found.segment.type !== optSpec.segmentType) return;
      const nextVal = this._runtime.readInput(key);
      if (String(found.segment.options?.[optSpec.optionKey] ?? "") === nextVal) return;
      this.controller.updateSegment(found.rowIndex, found.segment.id, {
        options: { [optSpec.optionKey]: nextVal },
      });
      this._runtime.notify(cx);
      return;
    }

    if (key === "splitDividerChar") {
      const nextVal = this._runtime.readInput("splitDividerChar");
      if (String(this.controller.getActiveProfile()?.splitDividerChar ?? "") === nextVal) return;
      this.controller.setSplitDividerChar(nextVal);
      this._runtime.notify(cx);
      return;
    }

    if (key === "snapshotName") {
      this._runtime.notify(cx);
    }
  }

  handleInputSubmit(key, cx) {
    if (key === "snapshotName") {
      this.saveSnapshot(cx);
    }
  }

  // ---- Menus, clipboard, notices, overlay ----

  setMachineMenuOpen(open, cx) {
    if (open) {
      this.machineMenuOpen = true;
      this.presetsMenuOpen = false;
      this.realTestDetailsOpen = false;
    } else {
      this.machineMenuOpen = false;
    }
    this._runtime.notify(cx);
  }

  setPresetsMenuOpen(open, cx) {
    if (open) {
      this.presetsMenuOpen = true;
      this.machineMenuOpen = false;
      this.realTestDetailsOpen = false;
    } else {
      this.presetsMenuOpen = false;
    }
    this._runtime.notify(cx);
  }

  setRealTestDetailsOpen(open, cx) {
    if (open) {
      this.realTestDetailsOpen = true;
      this.machineMenuOpen = false;
      this.presetsMenuOpen = false;
    } else {
      this.realTestDetailsOpen = false;
    }
    this._runtime.notify(cx);
  }

  copyLoginCommand(cmd, cx) {
    try {
      this._runtime.writeClipboard(cx, cmd);
    } catch {
      // Ignore clipboard host errors
    }
    this.copiedLoginCmd = true;
    invokeCancel(this._cancelCopyTimer);
    const token = ++this._copyResetToken;
    this._cancelCopyTimer = this._runtime.scheduleAfter(cx, 1800, (timerCx) => {
      if (!this._runtime.isClosed() && this._copyResetToken === token) {
        this.copiedLoginCmd = false;
        this._cancelCopyTimer = null;
        this._runtime.notify(timerCx);
      }
    });
    this._runtime.notify(cx);
  }

  dismissNotice(cx) {
    this.controller.setNotice(null, null);
    this._runtime.notify(cx);
  }

  closeMainOverlay(_cx) {
    this._runtime.closeOverlay();
  }

  // ---- Real Test & debounced local auto-rerun ----

  cancelPendingRealTestRerun() {
    this._realTestRerunToken += 1;
    invokeCancel(this._cancelRealTestTimer);
    this._cancelRealTestTimer = null;
  }

  maybeScheduleLocalRealTestRerun(cx) {
    this.cancelPendingRealTestRerun();
    const rt = this.controller.realTestResult;
    if (
      !rt ||
      rt.running ||
      !rt.ok ||
      this.controller.realTestViewMode !== "live" ||
      !this.controller.isRealTestStaleForWidth() ||
      !this.controller.isActiveMachineLocal()
    ) {
      return;
    }
    const token = this._realTestRerunToken;
    this._cancelRealTestTimer = this._runtime.scheduleAfter(cx, 120, (timerCx) => {
      if (
        !this._runtime.isClosed() &&
        this._realTestRerunToken === token &&
        !this.dragSession.isResizingWidth &&
        this.controller.isTargetMachineReady() &&
        this.controller.isRealTestStaleForWidth()
      ) {
        this._cancelRealTestTimer = null;
        this.runRealTest(timerCx);
      }
    });
  }

  runRealTest(cx) {
    this.cancelPendingRealTestRerun();
    if (this.controller.realTestResult?.running || !this.controller.isTargetMachineReady()) return;
    this.realTestDetailsOpen = false;
    this._runtime.spawn(cx, async (spawnCx) => {
      try {
        const res = await this.controller.runRealTest(this.controller.getActiveTargetId());
        if (this._runtime.isClosed()) return;
        if (res && res === this.controller.realTestResult && !res.ok) {
          this.realTestDetailsOpen = true;
        }
      } catch (err) {
        if (!this._runtime.isClosed()) {
          this.controller.setNotice("error", err?.i18n || err?.message || String(err));
        }
      }
      if (!this._runtime.isClosed()) {
        this._runtime.notify(spawnCx);
      }
    });
    this._runtime.notify(cx);
  }

  setScenario(id, cx) {
    this.cancelPendingRealTestRerun();
    this.realTestDetailsOpen = false;
    this.controller.setPreviewScenario(id);
    this._runtime.notify(cx);
  }

  setRealTestViewMode(mode, cx) {
    this.cancelPendingRealTestRerun();
    if (mode === "live" && this.controller.isRealTestStaleForWidth()) {
      this.runRealTest(cx);
      return;
    }
    this.controller.setRealTestViewMode(mode);
    this._runtime.notify(cx);
  }

  clearRealTest(cx) {
    this.cancelPendingRealTestRerun();
    this.realTestDetailsOpen = false;
    this.controller.clearRealTest();
    this._runtime.notify(cx);
  }

  // ---- Drag Layout pointer & resize coordination ----

  recordRootBounds(bounds) {
    this.dragSession.recordRootBounds(bounds, this._zoom());
  }

  onPreviewStageSizeChange(sz, cx) {
    if (this.dragSession.updatePreviewStageWidth(sz?.width, this._zoom())) {
      this._runtime.notify(cx);
    }
  }

  startWidthDrag(e, cx) {
    if (!this.dragSession.startWidthDrag(e?.position, this.controller.previewColumns, this._zoom())) {
      return;
    }
    this._runtime.focusTarget("main");
    this.cancelPendingRealTestRerun();
    this._runtime.notify(cx);
  }

  resetPreviewColumns(cx) {
    this.dragSession.resetWidthDrag();
    this.controller.setPreviewColumns(DEFAULT_PREVIEW_COLUMNS);
    this.maybeScheduleLocalRealTestRerun(cx);
    this._runtime.notify(cx);
  }

  cancelActiveDrags(cx) {
    const res = this.dragSession.cancelActiveDrags();
    if (!res.cancelled) return false;
    if (res.hadWidthDrag) {
      this.maybeScheduleLocalRealTestRerun(cx);
    }
    this._runtime.notify(cx);
    return true;
  }

  handleWindowMouseMove(e, cx) {
    const step = this.dragSession.handlePointerMove({
      position: e?.position,
      pressedButton: e?.pressed_button,
      zoom: this._zoom(),
      currentColumns: this.controller.previewColumns,
      rows: this._activeRows(),
    });
    if (step.kind === "width-ended") {
      this.maybeScheduleLocalRealTestRerun(cx);
      this._runtime.notify(cx);
      return;
    }
    if (step.kind === "width-update") {
      if (step.changed) {
        this.controller.setPreviewColumns(step.columns);
        this._runtime.notify(cx);
      }
      return;
    }
    if (step.notify) {
      this._runtime.notify(cx);
    }
  }

  handleWindowMouseUpLeft(_e, cx) {
    const outcome = this.dragSession.handlePointerUpLeft();
    if (outcome.kind === "idle") return;

    if (outcome.kind === "width-ended") {
      this.maybeScheduleLocalRealTestRerun(cx);
      this._runtime.notify(cx);
      return;
    }
    if (outcome.kind === "drop-palette") {
      this.controller.insertSegmentAt(
        outcome.rowIndex,
        outcome.side,
        outcome.slotIndex,
        outcome.segmentType
      );
      this.inspectorTab = "segment";
      this.syncInputsFromSelection();
    } else if (outcome.kind === "drop-canvas") {
      this.controller.moveSegmentToSlot(
        outcome.fromRow,
        outcome.fromSide,
        outcome.segmentId,
        outcome.toRow,
        outcome.toSide,
        outcome.slotIndex
      );
      this.inspectorTab = "segment";
      this.syncInputsFromSelection();
    } else if (outcome.kind === "click-canvas") {
      this.controller.selectSegment(outcome.rowIndex, outcome.segmentId);
      this.inspectorTab = "segment";
      this.syncInputsFromSelection();
      this._runtime.focusTarget("main");
    }
    this._runtime.notify(cx);
  }

  setHoveredPaletteType(type, cx) {
    if (this.dragSession.setHoveredPaletteType(type)) {
      this._runtime.notify(cx);
    }
  }

  setHoveredChipId(id, cx) {
    if (this.dragSession.setHoveredChipId(id)) {
      this._runtime.notify(cx);
    }
  }

  startPaletteDrag(info, e, _cx) {
    this._runtime.focusTarget("main");
    this.dragSession.startPaletteDrag(info, e?.position, this._zoom());
  }

  startCanvasDrag(info, e, _cx) {
    this._runtime.focusTarget("main");
    this.dragSession.startCanvasDrag(info, e?.position, this._zoom());
  }

  recordZoneBounds(rowIndex, side, segmentCount, bounds, pos, cx) {
    if (
      this.dragSession.recordZoneBounds(
        rowIndex,
        side,
        segmentCount,
        bounds,
        pos,
        this._zoom(),
        this._activeRows()
      )
    ) {
      this._runtime.notify(cx);
    }
  }

  recordChipBounds(rowIndex, side, segIndex, bounds, pos, cx) {
    if (
      this.dragSession.recordChipBounds(
        rowIndex,
        side,
        segIndex,
        bounds,
        pos,
        this._zoom(),
        this._activeRows()
      )
    ) {
      this._runtime.notify(cx);
    }
  }

  // ---- Tier 1 canvas, style, inspector, presets, tabs ----

  setActiveTab(tabId, cx) {
    this.cancelPendingRealTestRerun();
    this.dragSession.clearHover();
    this.dragSession.clearMeasuredBounds();
    this.realTestDetailsOpen = false;
    this.controller.setActiveTab(tabId);
    this.syncInputsFromSelection();
    this._runtime.notify(cx);
  }

  loadPreset(presetId, cx) {
    this.presetsMenuOpen = false;
    this.dragSession.clearMeasuredBounds();
    this.controller.loadPreset(presetId);
    this.syncInputsFromSelection();
    this._runtime.notify(cx);
  }

  addSegment(rowIdx, side, type, cx) {
    this.dragSession.clearMeasuredBounds();
    this.controller.addSegment(rowIdx, side, type);
    this.inspectorTab = "segment";
    this.syncInputsFromSelection();
    this._runtime.notify(cx);
  }

  selectRow(rowIdx, cx) {
    if (this.dragSession.isClickSuppressed()) return;
    this.controller.selectRow(rowIdx);
    this._runtime.notify(cx);
  }

  addRow(cx) {
    this.dragSession.clearMeasuredBounds();
    this.controller.addRow();
    this._runtime.notify(cx);
  }

  removeRow(rowIdx, cx) {
    this.dragSession.clearMeasuredBounds();
    this.controller.removeRow(rowIdx);
    this.syncInputsFromSelection();
    this._runtime.notify(cx);
  }

  selectSegment(rowIdx, segId, cx) {
    if (this.dragSession.isClickSuppressed()) return;
    this.controller.selectSegment(rowIdx, segId);
    this.inspectorTab = "segment";
    this.syncInputsFromSelection();
    this._runtime.focusTarget("main");
    this._runtime.notify(cx);
  }

  toggleSegment(rowIdx, side, segId, cx) {
    this.controller.toggleSegment(rowIdx, side, segId);
    this._runtime.notify(cx);
  }

  swapSegmentSide(rowIdx, side, segId, cx) {
    this.dragSession.clearMeasuredBounds();
    this.controller.swapSegmentSide(rowIdx, side, segId);
    this._runtime.notify(cx);
  }

  removeSegment(rowIdx, side, segId, cx) {
    this.dragSession.clearMeasuredBounds();
    this.controller.removeSegment(rowIdx, side, segId);
    this.syncInputsFromSelection();
    this._runtime.notify(cx);
  }

  updateSegment(rowIdx, segId, patch, cx) {
    this.controller.updateSegment(rowIdx, segId, patch);
    this._runtime.notify(cx);
  }

  setSplitDivider(style, cx) {
    this.controller.setSplitDivider(style);
    this.syncInputsFromSelection();
    this._runtime.notify(cx);
  }

  updateStyle(patch, cx) {
    this.controller.updateProfileStyle(patch);
    this._runtime.notify(cx);
  }

  setInspectorTab(tab, cx) {
    this.inspectorTab = tab === "style" ? "style" : "segment";
    this._runtime.notify(cx);
  }

  setInheritShared(targetId, inherit, cx) {
    this.dragSession.clearMeasuredBounds();
    this.controller.setTargetInheritShared(targetId, inherit);
    this.syncInputsFromSelection();
    this._runtime.notify(cx);
  }

  updateTargetNative(targetId, patch, cx) {
    this.controller.updateTargetNative(targetId, patch);
    this._runtime.notify(cx);
  }

  // ---- Tier 2 Codex actions ----

  toggleCodexItem(itemId, cx) {
    this.controller.toggleCodexItem(itemId);
    this._runtime.notify(cx);
  }

  moveCodexItem(itemId, dir, cx) {
    this.controller.moveCodexItem(itemId, dir);
    this._runtime.notify(cx);
  }

  setCodexUseColors(useColors, cx) {
    this.controller.setCodexUseColors(useColors);
    this._runtime.notify(cx);
  }

  resetCodexItemsToDefault(cx) {
    this.controller.resetCodexItemsToDefault();
    this._runtime.notify(cx);
  }

  syncSharedToCodex(cx) {
    this.controller.syncSharedToCodex();
    this._runtime.notify(cx);
  }

  importCodexFromDisk(cx) {
    this.controller.importCodexFromDisk();
    this._runtime.notify(cx);
  }

  dismissCodexSyncReport(cx) {
    this.controller.dismissCodexSyncReport();
    this._runtime.notify(cx);
  }

  // ---- Apply modal & Snapshots drawer async choreography ----

  openApplyModal(cx, { awaitHydration = false } = {}) {
    if (this.controller.hydrated && !this.controller.isTargetMachineReady() && !awaitHydration) {
      return;
    }
    this._closePopovers();
    if (!this.controller.hydrated && !awaitHydration) {
      this.controller.setNotice("info", msg("notice.loadingConfig"));
      this._runtime.notify(cx);
    }
    this._runtime.spawn(cx, async (spawnCx) => {
      try {
        if (!this.controller.hydrated) {
          await this.controller.waitForHydration();
          if (this._runtime.isClosed()) return;
          this.syncInputsFromSelection();
        }
        const tabArg = this.controller.activeTab === "shared" ? null : this.controller.activeTab;
        await this.controller.openApplyModal(tabArg);
        if (this._runtime.isClosed()) return;
        this._focusInnerOverlay();
      } catch (err) {
        if (!this._runtime.isClosed()) {
          this.controller.setNotice("error", err?.i18n || err?.message || String(err));
        }
      }
      if (!this._runtime.isClosed()) {
        this._runtime.notify(spawnCx);
      }
    });
  }

  closeApplyModal(cx) {
    if (this.controller.applyModal?.busy) return;
    this.controller.closeApplyModal();
    this._restoreFocusAfterApplyModal();
    this._runtime.notify(cx);
  }

  refreshApplyModal(cx) {
    this._runAsyncAction(() => this.controller.refreshApplyModal(), cx);
  }

  confirmApply(cx) {
    if (this.controller.applyModal?.busy) return;
    this._runtime.spawn(cx, async (spawnCx) => {
      try {
        const outcome = await this.controller.confirmApply();
        if (this._runtime.isClosed()) return;
        if (outcome?.ok) {
          const body = outcome.toastBody || outcome.notice?.text || msg("notice.configUpdated");
          this._runtime.showToast({
            title: msg("app.title"),
            body,
            level: "success",
          });
          this._restoreFocusAfterApplyModal();
        }
      } catch (err) {
        if (!this._runtime.isClosed()) {
          this.controller.setNotice("error", err?.i18n || err?.message || String(err));
        }
      }
      if (!this._runtime.isClosed()) {
        this._runtime.notify(spawnCx);
      }
    });
  }

  toggleApplyTarget(targetId, cx) {
    this._runAsyncAction(() => this.controller.toggleApplyTarget(targetId), cx);
  }

  openSnapshotsDrawer(cx, { awaitHydration = false } = {}) {
    this._closePopovers();
    this._runtime.spawn(cx, async (spawnCx) => {
      try {
        if (awaitHydration && !this.controller.hydrated) {
          await this.controller.waitForHydration();
          if (this._runtime.isClosed()) return;
          this.syncInputsFromSelection();
        }
        await this.controller.openSnapshotsDrawer();
        if (this._runtime.isClosed()) return;
        this._focusInnerOverlay();
      } catch (err) {
        if (!this._runtime.isClosed()) {
          this.controller.setNotice("error", err?.i18n || err?.message || String(err));
        }
      }
      if (!this._runtime.isClosed()) {
        this._runtime.notify(spawnCx);
      }
    });
    if (this.controller.hydrated) {
      this.controller.setSnapshotsDrawerOpen(true);
      this._focusInnerOverlay();
    }
    this._runtime.notify(cx);
  }

  closeSnapshotsDrawer(cx) {
    if (this.focusedInputKey === "snapshotName" || this.focusedInputKey === "snapshotNote") {
      this._runtime.blurInput(this.focusedInputKey);
      this.focusedInputKey = null;
    }
    this.controller.closeSnapshotsDrawer();
    this._runtime.focusTarget("main");
    this._runtime.notify(cx);
  }

  toggleSnapshotsDrawer(cx) {
    if (this.controller.snapshotsDrawerOpen) {
      this.closeSnapshotsDrawer(cx);
    } else {
      this.openSnapshotsDrawer(cx);
    }
  }

  saveSnapshot(cx) {
    if (this.controller.snapshotBusy || !this.controller.hydrated) return;
    const name = this._runtime.readInput("snapshotName").trim();
    if (!name) return;
    const note = this._runtime.readInput("snapshotNote").trim();
    const savePromise = this.controller.saveNamedSnapshot({ name, note });
    savePromise.catch(() => {});
    this._runtime.notify(cx);
    this._runtime.spawn(cx, async (spawnCx) => {
      try {
        const saved = await savePromise;
        if (this._runtime.isClosed()) return;
        if (saved) {
          this._withSyncingInputs(() => {
            this._runtime.writeInput("snapshotName", "");
            this._runtime.writeInput("snapshotNote", "");
          });
        }
      } catch (err) {
        if (!this._runtime.isClosed()) {
          this.controller.setNotice("error", err?.i18n || err?.message || String(err));
        }
      }
      if (!this._runtime.isClosed()) {
        this._runtime.notify(spawnCx);
      }
    });
  }

  loadSnapshotDraft(id, cx) {
    this._runAsyncAction(() => this.controller.loadSnapshotIntoDraft(id), cx, { syncInputs: true });
  }

  openRestoreAndApplySnapshot(id, cx) {
    this._runAsyncAction(() => this.controller.openRestoreAndApplySnapshot(id), cx, {
      syncInputs: true,
      focusOverlay: true,
    });
  }

  deleteSnapshot(id, cx) {
    this._runAsyncAction(() => this.controller.deleteNamedSnapshot(id), cx);
  }

  openUndoLastApply(targetId, cx) {
    this._runAsyncAction(() => this.controller.openUndoLastApplyModal(targetId), cx, {
      focusOverlay: true,
    });
  }

  openRestoreOriginal(targetId, cx) {
    this._runAsyncAction(() => this.controller.openRestoreOriginalModal(targetId), cx, {
      focusOverlay: true,
    });
  }

  openResetTargetModal(targetId, cx) {
    this._runAsyncAction(() => this.controller.openResetTargetModal(targetId), cx, {
      focusOverlay: true,
    });
  }

  openRestoreAllOriginals(cx) {
    this._runAsyncAction(() => this.controller.openRestoreAllOriginalsModal(), cx, {
      focusOverlay: true,
    });
  }

  refreshAll(cx) {
    this._runAsyncAction(async () => {
      await this.controller.refreshInspections();
      await this.controller.refreshBackupsAndSnapshots();
    }, cx);
  }
}

export function createWorkbenchShell(options) {
  return new WorkbenchShell(options);
}
