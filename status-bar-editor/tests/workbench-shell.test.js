import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { createDragLayoutSession } from "../mods/status-bar-editor/core/drag-layout.js";
import { createWorkbenchShell } from "../mods/status-bar-editor/core/workbench-shell.js";

function createFakeShellRuntime({ overlay = true, reenterInputChangeOnWrite = false } = {}) {
  let closed = false;
  let zoom = 1;
  let notifyCount = 0;
  let closeOverlayCount = 0;
  let clipboardText = null;
  let nextTimerId = 1;
  let shellRef = null;
  const focusHistory = [];
  const blurHistory = [];
  const toasts = [];
  const inputs = new Map();
  const timers = new Map();
  const pendingTasks = [];
  const fakeCx = { tag: "fake-cx" };

  const runtime = {
    isClosed: () => closed,
    getZoom: () => zoom,
    notify() {
      notifyCount += 1;
    },
    spawn(_cx, fn) {
      const p = Promise.resolve().then(() => fn(fakeCx));
      pendingTasks.push(p);
      return p;
    },
    scheduleAfter(_cx, ms, cb) {
      const id = nextTimerId++;
      timers.set(id, { id, ms, cb, cancelled: false });
      return () => {
        const entry = timers.get(id);
        if (entry) {
          entry.cancelled = true;
          timers.delete(id);
        }
      };
    },
    focusTarget(target) {
      focusHistory.push(target);
    },
    blurInput(key) {
      blurHistory.push(key);
    },
    readInput(key) {
      return inputs.get(key) ?? "";
    },
    writeInput(key, value) {
      inputs.set(key, String(value ?? ""));
      if (reenterInputChangeOnWrite && shellRef) {
        shellRef.handleInputChange(key, fakeCx);
      }
    },
    writeClipboard(_cx, text) {
      clipboardText = text;
    },
    showToast(toast) {
      toasts.push(toast);
    },
    closeOverlay() {
      if (!overlay) return false;
      closeOverlayCount += 1;
      return true;
    },
  };

  return {
    runtime,
    cx: fakeCx,
    inputs,
    focusHistory,
    blurHistory,
    toasts,
    attachShell(shell) {
      shellRef = shell;
    },
    setClosed(val) {
      closed = Boolean(val);
    },
    setZoom(val) {
      zoom = val;
    },
    setOverlay(val) {
      overlay = Boolean(val);
    },
    getNotifyCount: () => notifyCount,
    getCloseOverlayCount: () => closeOverlayCount,
    getClipboard: () => clipboardText,
    pendingTimerCount: () => timers.size,
    flushTimers() {
      const batch = Array.from(timers.values());
      timers.clear();
      for (const entry of batch) {
        if (!entry.cancelled) entry.cb(fakeCx);
      }
    },
    async drainAsync() {
      while (pendingTasks.length > 0) {
        const batch = pendingTasks.splice(0, pendingTasks.length);
        await Promise.all(batch);
      }
    },
  };
}

test("WorkbenchShell owns ephemeral UI flags, menu mutual exclusion, clipboard copy timer, and Escape priority cascade", async (t) => {
  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  const dragSession = createDragLayoutSession();
  const rt = createFakeShellRuntime({ overlay: true });
  const shell = createWorkbenchShell({
    controller: ctrl,
    dragSession,
    runtime: rt.runtime,
  });
  rt.attachShell(shell);

  // Initial ephemeral UI state
  assert.equal(shell.inspectorTab, "segment");
  assert.equal(shell.machineMenuOpen, false);
  assert.equal(shell.presetsMenuOpen, false);
  assert.equal(shell.realTestDetailsOpen, false);
  assert.equal(shell.copiedLoginCmd, false);

  // Menu mutual exclusion
  shell.setMachineMenuOpen(true, rt.cx);
  assert.equal(shell.machineMenuOpen, true);
  shell.setPresetsMenuOpen(true, rt.cx);
  assert.equal(shell.presetsMenuOpen, true);
  assert.equal(shell.machineMenuOpen, false);
  shell.setRealTestDetailsOpen(true, rt.cx);
  assert.equal(shell.realTestDetailsOpen, true);
  assert.equal(shell.presetsMenuOpen, false);

  // Copy login command + timed reset + dispose timer cleanup
  shell.copyLoginCommand("hc machine login devbox", rt.cx);
  assert.equal(rt.getClipboard(), "hc machine login devbox");
  assert.equal(shell.copiedLoginCmd, true);
  assert.equal(rt.pendingTimerCount(), 1);
  rt.flushTimers();
  assert.equal(shell.copiedLoginCmd, false);

  shell.copyLoginCommand("hc machine login staging", rt.cx);
  assert.equal(rt.pendingTimerCount(), 1);
  shell.dispose();
  assert.equal(rt.pendingTimerCount(), 0, "dispose cancels active shell timers");

  // Full 6-level Escape priority cascade:
  // Set up all 6 layers simultaneously:
  // 1. Active Drag Layout drag
  // 2. Open Apply modal
  // 3. Open Snapshots drawer
  // 4. Open popover menu
  // 5. Focused text input
  // 6. Main overlay
  await ctrl.openApplyModal("claude");
  ctrl.setSnapshotsDrawerOpen(true);
  shell.setMachineMenuOpen(true, rt.cx);
  shell.handleInputFocus("prefix");
  shell.startWidthDrag({ position: { x: 400, y: 40 } }, rt.cx);
  assert.equal(dragSession.isResizingWidth, true);

  // Level 1: Escape cancels active Drag Layout drag first (modal/drawer/popover/input/overlay untouched)
  assert.equal(shell.handleKeyDown({ key: "Escape" }, rt.cx), true);
  assert.equal(dragSession.isResizingWidth, false);
  assert.ok(ctrl.applyModal, "Apply modal stays open after Escape cancels drag");
  assert.equal(ctrl.snapshotsDrawerOpen, true);
  assert.equal(shell.machineMenuOpen, true);
  assert.equal(shell.focusedInputKey, "prefix");
  assert.equal(rt.getCloseOverlayCount(), 0);

  // Level 2: Escape closes Apply modal next (restoring focus to Snapshots drawer)
  assert.equal(shell.handleKeyDown({ key: "Escape" }, rt.cx), true);
  assert.equal(ctrl.applyModal, null);
  assert.equal(rt.focusHistory.at(-1), "drawer");
  assert.equal(ctrl.snapshotsDrawerOpen, true);
  assert.equal(shell.machineMenuOpen, true);

  // Level 3: Escape closes Snapshots drawer next (restoring focus to main)
  assert.equal(shell.handleKeyDown({ key: "Escape" }, rt.cx), true);
  assert.equal(ctrl.snapshotsDrawerOpen, false);
  assert.equal(rt.focusHistory.at(-1), "main");
  assert.equal(shell.machineMenuOpen, true);

  // Level 4: Escape closes open Machine/Presets/RealTest popovers next
  assert.equal(shell.handleKeyDown({ key: "Escape" }, rt.cx), true);
  assert.equal(shell.machineMenuOpen, false);
  assert.equal(shell.presetsMenuOpen, false);
  assert.equal(shell.realTestDetailsOpen, false);
  assert.equal(shell.focusedInputKey, "prefix");
  assert.equal(rt.getCloseOverlayCount(), 0);

  // Level 5: Escape blurs focused text input next (does not close main overlay)
  assert.equal(shell.handleKeyDown({ key: "Escape" }, rt.cx), true);
  assert.equal(shell.focusedInputKey, null);
  assert.deepEqual(rt.blurHistory, ["prefix"]);
  assert.equal(rt.focusHistory.at(-1), "main");
  assert.equal(rt.getCloseOverlayCount(), 0);

  // Level 6: Escape finally closes main overlay
  assert.equal(shell.handleKeyDown({ key: "Escape" }, rt.cx), true);
  assert.equal(rt.getCloseOverlayCount(), 1);

  // In full tab mode (no overlay), Escape at level 6 returns false and does not close overlay
  rt.setOverlay(false);
  assert.equal(shell.handleKeyDown({ key: "Escape" }, rt.cx), false);
  assert.equal(rt.getCloseOverlayCount(), 1);
});

test("WorkbenchShell arrow-key Segment nudging reorders on Tier 1 canvas and stays suppressed in inputs, overlays, and Codex", async (t) => {
  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  // Add a second row so up/down nudging has a destination row
  ctrl.addRow();
  ctrl.selectRow(0);
  const row0Left = ctrl.getActiveProfile().rows[0].left;
  assert.ok(row0Left.length >= 2, "default row 0 left has at least 2 segments");
  const firstId = row0Left[0].id;
  const secondId = row0Left[1].id;
  ctrl.selectSegment(0, firstId);

  const dragSession = createDragLayoutSession();
  dragSession.recordZoneBounds(0, "left", row0Left.length, { x: 0, y: 0, width: 200, height: 40 });
  const rt = createFakeShellRuntime();
  const shell = createWorkbenchShell({ controller: ctrl, dragSession, runtime: rt.runtime });
  rt.attachShell(shell);

  // Right nudges first segment past second segment and clears measured bounds
  assert.equal(shell.handleKeyDown({ key: "ArrowRight" }, rt.cx), true);
  assert.equal(ctrl.getActiveProfile().rows[0].left[1].id, firstId);
  assert.equal(ctrl.getActiveProfile().rows[0].left[0].id, secondId);
  assert.deepEqual(dragSession.zoneRects, {}, "nudging clears measured bounds");

  // Left nudges it back
  assert.equal(shell.handleKeyDown({ key: "left" }, rt.cx), true);
  assert.equal(ctrl.getActiveProfile().rows[0].left[0].id, firstId);

  // Down moves it to row 1, Up moves it back to row 0
  assert.equal(shell.handleKeyDown({ key: "ArrowDown" }, rt.cx), true);
  assert.equal(ctrl.selectedRowIndex, 1);
  assert.equal(ctrl.getActiveProfile().rows[1].left.some((s) => s.id === firstId), true);
  assert.equal(shell.handleKeyDown({ key: "ArrowUp" }, rt.cx), true);
  assert.equal(ctrl.selectedRowIndex, 0);

  // Suppressed while a text input is focused
  const orderBefore = ctrl.getActiveProfile().rows[0].left.map((s) => s.id);
  shell.handleInputFocus("prefix");
  assert.equal(shell.handleKeyDown({ key: "ArrowLeft" }, rt.cx), false);
  assert.deepEqual(ctrl.getActiveProfile().rows[0].left.map((s) => s.id), orderBefore);
  shell.handleInputBlur("prefix");

  // Suppressed while popover menu is open
  shell.setPresetsMenuOpen(true, rt.cx);
  assert.equal(shell.handleKeyDown({ key: "ArrowLeft" }, rt.cx), false);
  assert.deepEqual(ctrl.getActiveProfile().rows[0].left.map((s) => s.id), orderBefore);
  shell.setPresetsMenuOpen(false, rt.cx);

  // Suppressed while Snapshots drawer is open
  ctrl.setSnapshotsDrawerOpen(true);
  assert.equal(shell.handleKeyDown({ key: "ArrowLeft" }, rt.cx), false);
  ctrl.setSnapshotsDrawerOpen(false);

  // Suppressed while Apply modal is open
  await ctrl.openApplyModal("claude");
  assert.equal(shell.handleKeyDown({ key: "ArrowLeft" }, rt.cx), false);
  ctrl.closeApplyModal();

  // Suppressed on Codex tab
  ctrl.setActiveTab("codex");
  assert.equal(shell.handleKeyDown({ key: "ArrowLeft" }, rt.cx), false);
});

test("WorkbenchShell synchronizes text inputs from Capabilities SEGMENT_TEXT_OPTION_SPECS without spurious spec edits", async (t) => {
  const { SEGMENT_TEXT_OPTION_SPECS } = await import(
    "../mods/status-bar-editor/core/capabilities.js"
  );
  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  const dragSession = createDragLayoutSession();
  // Enable synchronous re-entry of handleInputChange inside writeInput (mimics GPUI InputState.set_value)
  const rt = createFakeShellRuntime({ reenterInputChangeOnWrite: true });
  const shell = createWorkbenchShell({ controller: ctrl, dragSession, runtime: rt.runtime });
  rt.attachShell(shell);

  // Syncing from initial hydrated selection must NOT dirty the spec despite re-entrant change callbacks
  assert.equal(ctrl.isDirty(), false);
  shell.syncInputsFromSelection();
  assert.equal(ctrl.isDirty(), false, "selection sync must not trigger spurious spec edits");
  assert.equal(rt.inputs.get("prefix"), ctrl.findSelectedSegment().segment.prefix ?? "");
  assert.equal(rt.inputs.get("splitDividerChar"), ctrl.getActiveProfile().splitDividerChar ?? "─");

  // User edits prefix input
  rt.inputs.set("prefix", ">> ");
  shell.handleInputChange("prefix", rt.cx);
  assert.equal(ctrl.findSelectedSegment().segment.prefix, ">> ");
  assert.equal(ctrl.isDirty(), true);

  // User edits splitDividerChar input
  rt.inputs.set("splitDividerChar", "·");
  shell.handleInputChange("splitDividerChar", rt.cx);
  assert.equal(ctrl.getActiveProfile().splitDividerChar, "·");

  // Every text option declared in Capabilities SEGMENT_TEXT_OPTION_SPECS syncs & edits cleanly
  assert.ok(SEGMENT_TEXT_OPTION_SPECS.length >= 2, "expected at least 2 Segment text option specs");
  for (const optSpec of SEGMENT_TEXT_OPTION_SPECS) {
    shell.addSegment(0, "right", optSpec.segmentType, rt.cx);
    assert.equal(
      rt.inputs.get(optSpec.inputKey),
      String(ctrl.findSelectedSegment().segment.options?.[optSpec.optionKey] ?? optSpec.default)
    );
    const updatedValue = `val-${optSpec.optionKey}`;
    rt.inputs.set(optSpec.inputKey, updatedValue);
    shell.handleInputChange(optSpec.inputKey, rt.cx);
    assert.equal(ctrl.findSelectedSegment().segment.options[optSpec.optionKey], updatedValue);
  }

  // Selecting a non-matching segment clears other segment text inputs without mutating them
  const firstSeg = ctrl.getActiveProfile().rows[0].left[0];
  shell.selectSegment(0, firstSeg.id, rt.cx);
  assert.equal(rt.inputs.get("prefix"), ">> ");
  for (const optSpec of SEGMENT_TEXT_OPTION_SPECS) {
    if (firstSeg.type !== optSpec.segmentType) {
      assert.equal(rt.inputs.get(optSpec.inputKey), "");
    }
  }

  // Editing snapshotName notifies (so Save button updates) without mutating spec
  const notifyBefore = rt.getNotifyCount();
  rt.inputs.set("snapshotName", "My Snapshot");
  shell.handleInputChange("snapshotName", rt.cx);
  assert.equal(rt.getNotifyCount(), notifyBefore + 1);
});

test("WorkbenchShell replays launchProps after async hydration and routes focus/apply/snapshots commands", async (t) => {
  const localPorts = await createTempHostPorts(t);
  const remotePorts = await createTempHostPorts(t);
  remotePorts.machine = "devbox";

  const machines = [
    { id: null, isLocal: true, label: "This computer", state: "connected" },
    { id: "devbox", isLocal: false, label: "devbox", state: "connected" },
  ];

  // 1) launchProps replay: initialMachine + initialTab + initialAction: "apply"
  const ctrl1 = new WorkbenchController({
    ports: localPorts,
    localStoragePorts: localPorts,
    createTargetPorts: (m) => (m === "devbox" ? remotePorts : localPorts),
    listMachines: async () => machines,
  });
  const rt1 = createFakeShellRuntime();
  const shell1 = createWorkbenchShell({
    controller: ctrl1,
    dragSession: createDragLayoutSession(),
    runtime: rt1.runtime,
    launchProps: { initialMachine: "devbox", initialTab: "pi", initialAction: "apply" },
  });
  rt1.attachShell(shell1);

  shell1.startHydration(rt1.cx, { spaces: [], rawMachines: [{ name: "devbox", layout: "connected" }] });
  await rt1.drainAsync();

  assert.equal(ctrl1.hydrated, true);
  assert.equal(ctrl1.activeMachine, "devbox");
  assert.equal(ctrl1.activeTab, "pi");
  assert.ok(ctrl1.applyModal, "initialAction: apply opens Apply modal after hydration");
  assert.equal(ctrl1.applyModal.targetId, "pi");
  assert.equal(rt1.focusHistory.at(-1), "modal");

  // 2) launchProps replay: initialAction: "snapshots" + command routing
  const ctrl2 = new WorkbenchController({ ports: localPorts });
  const rt2 = createFakeShellRuntime();
  const shell2 = createWorkbenchShell({
    controller: ctrl2,
    dragSession: createDragLayoutSession(),
    runtime: rt2.runtime,
    launchProps: { initialTab: "claude", initialAction: "snapshots" },
  });
  rt2.attachShell(shell2);

  shell2.startHydration(rt2.cx, { spaces: [], rawMachines: [] });
  await rt2.drainAsync();
  assert.equal(ctrl2.activeTab, "claude");
  assert.equal(ctrl2.snapshotsDrawerOpen, true);
  assert.equal(rt2.focusHistory.at(-1), "drawer");

  // Command: focus respects modal > drawer > main priority
  assert.equal(shell2.handleCommand("focus", rt2.cx), true);
  assert.equal(rt2.focusHistory.at(-1), "drawer");

  shell2.setMachineMenuOpen(true, rt2.cx);
  assert.equal(shell2.handleCommand("apply", rt2.cx), true);
  await rt2.drainAsync();
  assert.equal(shell2.machineMenuOpen, false, "apply command closes open popovers");
  assert.ok(ctrl2.applyModal);
  assert.equal(rt2.focusHistory.at(-1), "modal");

  assert.equal(shell2.handleCommand("focus", rt2.cx), true);
  assert.equal(rt2.focusHistory.at(-1), "modal");

  shell2.closeApplyModal(rt2.cx);
  shell2.closeSnapshotsDrawer(rt2.cx);
  assert.equal(shell2.handleCommand("focus", rt2.cx), true);
  assert.equal(rt2.focusHistory.at(-1), "main");

  // Command: snapshots closes popovers and opens drawer
  shell2.setPresetsMenuOpen(true, rt2.cx);
  assert.equal(shell2.handleCommand("snapshots", rt2.cx), true);
  await rt2.drainAsync();
  assert.equal(shell2.presetsMenuOpen, false);
  assert.equal(ctrl2.snapshotsDrawerOpen, true);
  assert.equal(rt2.focusHistory.at(-1), "drawer");

  // Unknown command returns false
  assert.equal(shell2.handleCommand("unknown-cmd", rt2.cx), false);
});

test("WorkbenchShell coalesces live machine changes and manual refresh into one reconnect-and-auto-switch flow", async (t) => {
  const localPorts = await createTempHostPorts(t);
  const remotePorts = await createTempHostPorts(t);
  remotePorts.machine = "devbox";

  let devboxState = "needs_login";
  let listCalls = 0;
  let releaseFirstRefresh = null;
  const firstRefreshGate = new Promise((resolve) => {
    releaseFirstRefresh = resolve;
  });

  const ctrl = new WorkbenchController({
    ports: localPorts,
    localStoragePorts: localPorts,
    createTargetPorts: (m) => (m === "devbox" ? remotePorts : localPorts),
    listMachines: async () => {
      listCalls += 1;
      if (listCalls === 2) {
        await firstRefreshGate;
      }
      return [
        { id: null, isLocal: true, label: "This computer", state: "connected" },
        { id: "devbox", isLocal: false, label: "devbox", state: devboxState },
      ];
    },
  });

  const rt = createFakeShellRuntime();
  const shell = createWorkbenchShell({
    controller: ctrl,
    dragSession: createDragLayoutSession(),
    runtime: rt.runtime,
    launchProps: { initialMachine: "devbox" },
  });
  rt.attachShell(shell);

  // Hydrate while devbox is needs_login (listCalls === 1)
  shell.startHydration(rt.cx, { rawMachines: [{ name: "devbox", layout: "needs_login" }] });
  await rt.drainAsync();
  assert.equal(ctrl.activeMachine, "devbox");
  assert.equal(ctrl.machineStatus, "needs_login");
  assert.equal(listCalls, 1);

  // Same signature does not trigger a refresh
  assert.equal(
    shell.syncLiveMachines([{ name: "devbox", layout: "needs_login" }], rt.cx),
    false
  );
  await rt.drainAsync();
  assert.equal(listCalls, 1);

  // Machine transitions to loading -> connected while manual refresh is also clicked (burst coalescing)
  devboxState = "loading";
  assert.equal(
    shell.syncLiveMachines([{ name: "devbox", layout: "loading" }], rt.cx),
    true
  );
  // Let spawn start listCalls === 2 and block at firstRefreshGate
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(listCalls, 2);

  // Rapid burst while first refresh is still pending: live change + manual refresh click
  devboxState = "connected";
  shell.syncLiveMachines([{ name: "devbox", layout: "connected" }], rt.cx);
  shell.refreshMachines(rt.cx);
  shell.refreshMachines(rt.cx);
  assert.equal(listCalls, 2, "concurrent refreshes coalesce while one pass is pending");

  // Unblock first refresh: exactly one coalesced follow-up pass runs and auto-switches devbox to ready
  releaseFirstRefresh();
  await rt.drainAsync();

  assert.equal(ctrl.activeMachine, "devbox");
  assert.equal(ctrl.machineStatus, "ready", "auto-switched reconnected host back to ready");
  // Pass 1 (listCalls=2) -> queued Pass 2 (listCalls=3) -> switchMachine (skipListMachines=false -> listCalls=4)
  assert.equal(listCalls, 4, "burst collapsed into single queued pass plus reconnect switch");

  // Reconnect refresh must NOT override when the user switches away to local mid-flight
  devboxState = "needs_login";
  await ctrl.switchMachine("devbox");
  assert.equal(ctrl.machineStatus, "needs_login");

  let releaseSecondRefresh = null;
  const secondRefreshGate = new Promise((resolve) => {
    releaseSecondRefresh = resolve;
  });
  const origListMachines = ctrl.listMachinesFn;
  ctrl.listMachinesFn = async () => {
    await secondRefreshGate;
    return [
      { id: null, isLocal: true, label: "This computer", state: "connected" },
      { id: "devbox", isLocal: false, label: "devbox", state: "connected" },
    ];
  };
  shell.refreshMachines(rt.cx);
  await Promise.resolve();
  await Promise.resolve();
  // User manually switches to local while devbox refresh is in flight
  shell.selectMachine(null, rt.cx);
  releaseSecondRefresh();
  await rt.drainAsync();
  ctrl.listMachinesFn = origListMachines;
  assert.equal(ctrl.activeMachine, null, "mid-flight reconnect must not clobber user machine switch");
});

test("WorkbenchShell handles Apply/Snapshot/Real Test choreography, unified Snapshot save guard, and offline notices", async (t) => {
  const { createTranslator } = await import("../mods/status-bar-editor/core/i18n.js");
  const en = createTranslator("en").msg;

  // 1) Opening Apply while initial hydration is in flight for an offline remote host surfaces clear notice
  const localPorts = await createTempHostPorts(t);
  const offlineCtrl = new WorkbenchController({
    ports: localPorts,
    localStoragePorts: localPorts,
    listMachines: async () => [
      { id: null, isLocal: true, label: "This computer", state: "connected" },
      { id: "offline-box", isLocal: false, label: "offline-box", state: "needs_login" },
    ],
  });
  const offlineRt = createFakeShellRuntime();
  const offlineShell = createWorkbenchShell({
    controller: offlineCtrl,
    dragSession: createDragLayoutSession(),
    runtime: offlineRt.runtime,
    launchProps: { initialMachine: "offline-box" },
  });
  offlineRt.attachShell(offlineShell);

  offlineShell.startHydration(offlineRt.cx, { rawMachines: [{ name: "offline-box", layout: "needs_login" }] });
  offlineShell.openApplyModal(offlineRt.cx);
  await offlineRt.drainAsync();
  assert.equal(offlineCtrl.applyModal, null, "offline host must not open partial Apply modal");
  assert.equal(offlineCtrl.notice?.level, "error");
  assert.match(en(offlineCtrl.notice?.text), /offline-box/);

  // 2) Ready host: confirmApply emits localized msg toast and restores focus (drawer when open, main otherwise)
  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  const rt = createFakeShellRuntime();
  const shell = createWorkbenchShell({
    controller: ctrl,
    dragSession: createDragLayoutSession(),
    runtime: rt.runtime,
  });
  rt.attachShell(shell);

  shell.openSnapshotsDrawer(rt.cx);
  await rt.drainAsync();
  assert.equal(ctrl.snapshotsDrawerOpen, true);

  // Concurrent Snapshot saves share one unified guard (controller.snapshotBusy) and clear inputs on success
  rt.inputs.set("snapshotName", "Daily Setup");
  rt.inputs.set("snapshotNote", "Before experiment");
  shell.saveSnapshot(rt.cx);
  shell.saveSnapshot(rt.cx); // duplicate concurrent call must be ignored by unified guard
  shell.handleInputSubmit("snapshotName", rt.cx); // third concurrent submit also ignored
  await rt.drainAsync();

  assert.equal(ctrl.snapshots.length, 1, "concurrent saveSnapshot calls produce exactly one Snapshot");
  assert.equal(ctrl.snapshots[0].name, "Daily Setup");
  assert.equal(rt.inputs.get("snapshotName"), "", "snapshotName cleared after successful save");
  assert.equal(rt.inputs.get("snapshotNote"), "", "snapshotNote cleared after successful save");

  // Restore & Apply Snapshot from drawer -> confirmApply emits toast and restores focus to drawer
  shell.openRestoreAndApplySnapshot(ctrl.snapshots[0].id, rt.cx);
  await rt.drainAsync();
  assert.ok(ctrl.applyModal);
  assert.equal(rt.focusHistory.at(-1), "modal");

  shell.confirmApply(rt.cx);
  await rt.drainAsync();
  assert.equal(ctrl.applyModal, null);
  assert.equal(rt.toasts.length, 1);
  assert.equal(rt.toasts[0].level, "success");
  assert.equal(en(rt.toasts[0].title), "Status Bar Editor");
  assert.match(en(rt.toasts[0].body), /Daily Setup/);
  assert.equal(rt.focusHistory.at(-1), "drawer", "confirmApply restores focus to drawer when drawer is open");

  // Close drawer while a drawer input is focused: clears focusedInputKey so arrow nudging works again
  shell.handleInputFocus("snapshotName");
  shell.closeSnapshotsDrawer(rt.cx);
  assert.equal(shell.focusedInputKey, null, "closing Snapshots drawer clears drawer input focus");
  assert.equal(rt.blurHistory.at(-1), "snapshotName");

  // Failed Snapshot save preserves user inputs and surfaces error notice
  const origSaveSnapshot = ctrl.backupStore.saveSnapshot;
  ctrl.backupStore.saveSnapshot = async () => {
    throw new Error("disk full");
  };
  rt.inputs.set("snapshotName", "Unsaved Draft");
  rt.inputs.set("snapshotNote", "Keep me");
  shell.saveSnapshot(rt.cx);
  await rt.drainAsync();
  ctrl.backupStore.saveSnapshot = origSaveSnapshot;
  assert.equal(ctrl.notice?.level, "error");
  assert.match(String(ctrl.notice?.text), /disk full/);
  assert.equal(rt.inputs.get("snapshotName"), "Unsaved Draft", "failed save preserves snapshotName");
  assert.equal(rt.inputs.get("snapshotNote"), "Keep me", "failed save preserves snapshotNote");

  // Regular Apply -> confirmApply restores focus to main
  shell.openApplyModal(rt.cx);
  await rt.drainAsync();
  shell.confirmApply(rt.cx);
  await rt.drainAsync();
  assert.equal(rt.toasts.length, 2);
  assert.equal(rt.focusHistory.at(-1), "main", "confirmApply restores focus to main when drawer is closed");

  // Real Test: success stays closed, failure auto-opens realTestDetailsOpen
  shell.runRealTest(rt.cx);
  await rt.drainAsync();
  assert.equal(ctrl.realTestResult?.ok, true);
  assert.equal(shell.realTestDetailsOpen, false);

  // Force a failing Real Test by breaking exec on ports temporarily
  const origExec = ports.exec;
  ports.exec = async () => ({ code: 1, stdout: "", stderr: "runner boom" });
  shell.runRealTest(rt.cx);
  await rt.drainAsync();
  assert.equal(ctrl.realTestResult?.ok, false);
  assert.equal(shell.realTestDetailsOpen, true, "failing Real Test auto-opens diagnostics popover");
  ports.exec = origExec;

  shell.clearRealTest(rt.cx);
  assert.equal(ctrl.realTestResult, null);
  assert.equal(shell.realTestDetailsOpen, false);
});

test("WorkbenchShell coordinates Drag Layout pointer/resize sessions, debounced local Real Test reruns, and workbench actions", async (t) => {
  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  let clock = 5000;
  const dragSession = createDragLayoutSession({ now: () => clock });
  const rt = createFakeShellRuntime();
  const shell = createWorkbenchShell({
    controller: ctrl,
    dragSession,
    runtime: rt.runtime,
  });
  rt.attachShell(shell);

  // Record root + drop zone bounds and execute palette drag-and-drop
  shell.recordRootBounds({ x: 0, y: 0, width: 1200, height: 800 });
  shell.recordZoneBounds(
    0,
    "left",
    ctrl.getActiveProfile().rows[0].left.length,
    { x: 0, y: 0, width: 300, height: 48 },
    null,
    rt.cx
  );
  shell.recordZoneBounds(
    0,
    "right",
    ctrl.getActiveProfile().rows[0].right.length,
    { x: 0, y: 72, width: 300, height: 48 },
    null,
    rt.cx
  );
  const rightCountBefore = ctrl.getActiveProfile().rows[0].right.length;

  shell.startPaletteDrag(
    { segmentType: "clock", label: "Clock", sampleText: "12:00", colorToken: "muted" },
    { position: { x: 20, y: 20 } },
    rt.cx
  );
  shell.handleWindowMouseMove({ position: { x: 40, y: 90 }, pressed_button: "left" }, rt.cx);
  assert.equal(dragSession.isDraggingSegment, true);
  shell.handleWindowMouseUpLeft({}, rt.cx);

  assert.equal(dragSession.isDraggingSegment, false);
  assert.equal(ctrl.getActiveProfile().rows[0].right.length, rightCountBefore + 1);
  assert.equal(shell.inspectorTab, "segment");

  // Click immediately after drag is suppressed within 400ms window
  const prevRow = ctrl.selectedRowIndex;
  shell.addRow(rt.cx);
  assert.equal(ctrl.selectedRowIndex, 1);
  shell.selectRow(prevRow, rt.cx);
  assert.equal(ctrl.selectedRowIndex, 1);
  clock += 500;
  shell.selectRow(0, rt.cx);
  assert.equal(ctrl.selectedRowIndex, 0);

  // Canvas chip non-drag click selects segment, syncs inputs, and restores main focus
  const targetSeg = ctrl.getActiveProfile().rows[0].left[0];
  shell.startCanvasDrag(
    { rowIndex: 0, side: "left", segmentId: targetSeg.id, label: "Model", colorToken: "ansi4" },
    { position: { x: 50, y: 20 } },
    rt.cx
  );
  shell.handleWindowMouseUpLeft({}, rt.cx);
  assert.equal(ctrl.selectedSegmentId, targetSeg.id);
  assert.equal(rt.focusHistory.at(-1), "main");

  // Width resize drag + debounced local Real Test auto-rerun
  shell.runRealTest(rt.cx);
  await rt.drainAsync();
  assert.equal(ctrl.realTestResult?.ok, true);
  assert.equal(ctrl.realTestViewMode, "live");

  shell.onPreviewStageSizeChange({ width: 1200 }, rt.cx);
  shell.startWidthDrag({ position: { x: 500, y: 50 } }, rt.cx);
  shell.handleWindowMouseMove({ position: { x: 428, y: 50 }, pressed_button: "left" }, rt.cx);
  assert.equal(ctrl.previewColumns, 100);
  shell.handleWindowMouseUpLeft({}, rt.cx);
  assert.equal(rt.pendingTimerCount(), 1, "ending width drag schedules debounced local Real Test rerun");

  rt.flushTimers();
  await rt.drainAsync();
  assert.equal(ctrl.realTestResult?.capturedColumns, 100, "debounced rerun captured new preview width");

  // Drag to 80 cols -> cancel pending rerun via setScenario
  shell.startWidthDrag({ position: { x: 500, y: 50 } }, rt.cx);
  shell.handleWindowMouseMove({ position: { x: 428, y: 50 }, pressed_button: "left" }, rt.cx);
  shell.handleWindowMouseUpLeft({}, rt.cx);
  assert.equal(rt.pendingTimerCount(), 1);
  shell.setScenario("context_critical", rt.cx);
  assert.equal(rt.pendingTimerCount(), 0, "setScenario cancels pending Real Test rerun timer");

  shell.resetPreviewColumns(rt.cx);
  assert.equal(ctrl.previewColumns, 120);

  // Preset load, Codex actions, notice dismiss, drawer toggle, and overlay close
  shell.setPresetsMenuOpen(true, rt.cx);
  shell.loadPreset("minimal", rt.cx);
  assert.equal(shell.presetsMenuOpen, false);
  assert.ok(ctrl.notice);
  shell.dismissNotice(rt.cx);
  assert.equal(ctrl.notice, null);

  shell.setActiveTab("codex", rt.cx);
  assert.equal(ctrl.activeTab, "codex");
  shell.setCodexUseColors(false, rt.cx);
  assert.equal(ctrl.spec.targets.codex.useColors, false);
  shell.syncSharedToCodex(rt.cx);
  assert.ok(ctrl.lastCodexSyncReport);
  shell.dismissCodexSyncReport(rt.cx);
  assert.equal(ctrl.lastCodexSyncReport, null);

  shell.toggleSnapshotsDrawer(rt.cx);
  assert.equal(ctrl.snapshotsDrawerOpen, true);
  shell.toggleSnapshotsDrawer(rt.cx);
  assert.equal(ctrl.snapshotsDrawerOpen, false);

  const closeBefore = rt.getCloseOverlayCount();
  shell.closeMainOverlay(rt.cx);
  assert.equal(rt.getCloseOverlayCount(), closeBefore + 1);
});

test("WorkbenchShell Escape on focused Inspector input blurs input first (even after blur-before-Escape) and closes overlay on second Escape", async (t) => {
  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  const dragSession = createDragLayoutSession();
  const rt = createFakeShellRuntime({ overlay: true });
  const shell = createWorkbenchShell({
    controller: ctrl,
    dragSession,
    runtime: rt.runtime,
  });
  rt.attachShell(shell);

  // 1) Normal ordering: Prefix input focused -> first Escape blurs input & focuses main; dialog stays open
  shell.handleInputFocus("prefix");
  rt.inputs.set("prefix", "ai:");
  shell.handleInputChange("prefix", rt.cx);
  assert.equal(ctrl.findSelectedSegment().segment.prefix, "ai:");

  assert.equal(shell.handleInputEscape("prefix", rt.cx), true);
  assert.equal(shell.focusedInputKey, null);
  assert.deepEqual(rt.blurHistory, ["prefix"]);
  assert.equal(rt.focusHistory.at(-1), "main");
  assert.equal(rt.getCloseOverlayCount(), 0, "first Escape on focused input must keep dialog open");

  // Arrow-key nudging works immediately after blurring back to main
  const firstId = ctrl.getActiveProfile().rows[0].left[0].id;
  ctrl.selectSegment(0, firstId);
  assert.equal(shell.handleKeyDown({ key: "ArrowRight" }, rt.cx), true);
  assert.equal(ctrl.getActiveProfile().rows[0].left[1].id, firstId);

  // Second Escape (now from root surface) closes the main dialog overlay
  assert.equal(shell.handleEscape(rt.cx), true);
  assert.equal(rt.getCloseOverlayCount(), 1, "second Escape closes main dialog overlay");

  // 2) Blur-before-Escape ordering: if GPUI fires input blur before the input wrapper's Escape action,
  // focusedInputKey is already null, yet handleInputEscape still blurs & focuses main without closing overlay.
  shell.handleInputFocus("prefix");
  shell.handleInputBlur("prefix");
  assert.equal(shell.focusedInputKey, null);

  assert.equal(shell.handleInputEscape("prefix", rt.cx), true);
  assert.equal(rt.blurHistory.at(-1), "prefix");
  assert.equal(rt.focusHistory.at(-1), "main");
  assert.equal(rt.getCloseOverlayCount(), 1, "blur-before-Escape must NOT fall through to closeOverlay");

  // Follow-up root Escape closes overlay
  assert.equal(shell.handleEscape(rt.cx), true);
  assert.equal(rt.getCloseOverlayCount(), 2);

  // 3) handleInputEscape still honors higher-priority Levels 1-4 (drag -> Apply modal -> Snapshots drawer -> popover)
  shell.handleInputFocus("splitDividerChar");
  shell.setPresetsMenuOpen(true, rt.cx);
  assert.equal(shell.handleInputEscape("splitDividerChar", rt.cx), true);
  assert.equal(shell.presetsMenuOpen, false, "open popover closes before blurring input");
  assert.equal(shell.focusedInputKey, "splitDividerChar");
  assert.equal(rt.getCloseOverlayCount(), 2);

  // Snapshots drawer with focused drawer input closes drawer (Level 3) and restores main focus without closing main overlay
  ctrl.setSnapshotsDrawerOpen(true);
  shell.handleInputFocus("snapshotName");
  assert.equal(shell.handleEscape(rt.cx), true);
  assert.equal(ctrl.snapshotsDrawerOpen, false);
  assert.equal(shell.focusedInputKey, null);
  assert.equal(rt.blurHistory.at(-1), "snapshotName");
  assert.equal(rt.focusHistory.at(-1), "main");
  assert.equal(rt.getCloseOverlayCount(), 2);

  // Apply modal closes Apply modal (Level 2) and stays open when busy without closing main overlay
  await ctrl.openApplyModal("claude");
  ctrl.applyModal.busy = true;
  assert.equal(shell.handleEscape(rt.cx), true);
  assert.ok(ctrl.applyModal, "busy Apply modal ignores Escape");
  assert.equal(rt.getCloseOverlayCount(), 2);
  ctrl.applyModal.busy = false;
  assert.equal(shell.handleEscape(rt.cx), true);
  assert.equal(ctrl.applyModal, null);
  assert.equal(rt.focusHistory.at(-1), "main");
  assert.equal(rt.getCloseOverlayCount(), 2);
});

test("Status Bar Editor binds Escape actions across root, input, and inner-overlay key contexts", () => {
  const modDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../mods/status-bar-editor");
  const uiHelpersSrc = fs.readFileSync(path.join(modDir, "ui-helpers.js"), "utf8");
  const mainSrc = fs.readFileSync(path.join(modDir, "main.js"), "utf8");
  const inspectorSrc = fs.readFileSync(path.join(modDir, "inspector-view.js"), "utf8");
  const drawerSrc = fs.readFileSync(path.join(modDir, "snapshots-drawer.js"), "utf8");
  const modalSrc = fs.readFileSync(path.join(modDir, "apply-modal.js"), "utf8");

  assert.match(uiHelpersSrc, /SBE_ROOT_KEY_CONTEXT\s*=\s*"StatusBarEditorRoot"/);
  assert.match(uiHelpersSrc, /SBE_INPUT_KEY_CONTEXT\s*=\s*"StatusBarEditorInput"/);
  assert.match(uiHelpersSrc, /SBE_OVERLAY_KEY_CONTEXT\s*=\s*"StatusBarEditorInnerOverlay"/);
  assert.match(uiHelpersSrc, /action:\s*SBE_OVERLAY_ACTIONS\.escapeRoot,\s*context:\s*SBE_ROOT_KEY_CONTEXT/);
  assert.match(uiHelpersSrc, /action:\s*SBE_OVERLAY_ACTIONS\.blurInput,\s*context:\s*SBE_INPUT_KEY_CONTEXT/);
  assert.match(uiHelpersSrc, /action:\s*SBE_OVERLAY_ACTIONS\.closeOverlay,\s*context:\s*SBE_OVERLAY_KEY_CONTEXT/);

  assert.match(mainSrc, /\.key_context\(SBE_ROOT_KEY_CONTEXT\)/);
  assert.match(mainSrc, /\.on_action\(SBE_OVERLAY_ACTIONS\.escapeRoot,/);
  assert.match(inspectorSrc, /\.key_context\(SBE_INPUT_KEY_CONTEXT\)/);
  assert.match(inspectorSrc, /\.on_action\(SBE_OVERLAY_ACTIONS\.blurInput,/);
  assert.match(drawerSrc, /\.key_context\(SBE_OVERLAY_KEY_CONTEXT\)/);
  assert.match(modalSrc, /\.key_context\(SBE_OVERLAY_KEY_CONTEXT\)/);
});
