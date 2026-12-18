// GPUI-free WorkbenchController managing draft state, hydration, preview projection,
// Apply planning/confirmation, and Run Real Test execution via injected HostPorts.

import {
  MAX_ROWS,
  MIN_ROWS,
  SPLIT_DIVIDERS,
  cloneSpec,
  createDefaultSpec,
  createPresetProfile,
  createSegment,
  makeId,
  normalizeSpec,
  normalizeSplitDividerChar,
  resolveEffectiveProfile,
  serializeSpecForComparison,
} from "./schema.js";
import { editorDataPaths } from "./host-scripts.js";
import {
  DEFAULT_PREVIEW_COLUMNS,
  MAX_PREVIEW_COLUMNS,
  MIN_PREVIEW_COLUMNS,
  clampPreviewColumns,
} from "./drag-layout.js";
import {
  isLocalMachine,
  machineBackupSlug,
  mergeMachineList,
  normalizeMachineId,
} from "./machines.js";
import {
  buildTargetPreviewProjection,
  getMockScenarioForTarget,
} from "./mocks.js";
import {
  CODEX_DEFAULT_ITEMS,
  mapSharedProfileToCodex,
  resolveCodexItemId,
} from "./codex-items.js";
import { runRealTestForTarget } from "./real-test.js";
import { localizeMessage, msg } from "./i18n.js";
import { getAdapter, listAdapters, listTargetDescriptors } from "./adapters/index.js";
import {
  TARGET_IDS,
  createBackupStore,
} from "./backups.js";
import {
  describeApplyTransaction,
  executeApplyTransaction,
  planApplyTransaction,
  refreshApplyTransaction,
  updateApplyTransaction,
} from "./apply-transaction.js";

const DEFAULT_CUSTOM_DIVIDER_CHAR = "─";

const READY_ACTION_BY_MODE = Object.freeze({
  apply: "openApply",
  "snapshot-apply": "applySnapshot",
  undo: "undoLastApply",
  "restore-original": "restoreOriginal",
  reset: "resetTarget",
  "restore-all": "restoreAllOriginals",
});

function sanitizeSplitDividerStyle(style) {
  return SPLIT_DIVIDERS.includes(style) ? style : null;
}

function sanitizeSplitDividerChar(ch) {
  return normalizeSplitDividerChar(String(ch ?? ""), DEFAULT_CUSTOM_DIVIDER_CHAR);
}

function formatMachineUnavailableMessage(machineId, status, why = "") {
  const trimmedWhy = String(why || "").trim();
  if (status === "needs_login") {
    return trimmedWhy
      ? msg("machine.error.needsLoginWhy", { machine: machineId, why: trimmedWhy })
      : msg("machine.error.needsLogin", { machine: machineId });
  }
  if (status === "loading") {
    return trimmedWhy || msg("machine.error.connecting", { machine: machineId });
  }
  return trimmedWhy
    ? msg("machine.error.unreachableWhy", { machine: machineId, why: trimmedWhy })
    : msg("machine.error.unreachable", { machine: machineId });
}

export class WorkbenchController {
  constructor({
    ports,
    localStoragePorts = null,
    createTargetPorts = null,
    listMachines = null,
    initialMachine = null,
    beforeWriteHook = null,
    onChange = null,
  } = {}) {
    this.ports = ports;
    this.localStoragePorts = localStoragePorts || ports;
    this.createTargetPorts = typeof createTargetPorts === "function" ? createTargetPorts : null;
    this.listMachinesFn = typeof listMachines === "function" ? listMachines : null;
    this.beforeWriteHook = beforeWriteHook;
    this.onChange = onChange;

    this.activeMachine = normalizeMachineId(initialMachine);
    this.backupStore = this._createBackupStore(this.activeMachine);
    this.machines = mergeMachineList([], []);
    this.machineStatus = "ready"; // "ready" | "loading" | "needs_login" | "unreachable"
    this.machineError = null;
    this._hydrationSeq = 0;
    this._realTestSeq = 0;

    this.hydrated = false;
    this.hydrating = false;
    this.hydratePromise = null;
    this.snapshotBusy = false;
    this.spec = createDefaultSpec();
    this.persistedSnapshot = serializeSpecForComparison(this.spec);

    this.activeTab = "shared"; // "shared" | "claude" | "antigravity" | "codex" | "pi"
    this.selectedRowIndex = 0;
    this.selectedSegmentId = this.spec.shared.rows[0]?.left[0]?.id ?? null;

    this.previewColumns = DEFAULT_PREVIEW_COLUMNS;
    this.previewScenarioId = "working";
    this.inspections = {};
    this.backupSummaries = {};
    this.snapshots = [];
    this.snapshotsDrawerOpen = false;
    this.lastRestoreReport = null;
    this.applyModal = null;
    this.realTestResult = null;
    this.realTestViewMode = "sim"; // "sim" | "live"
    this.notice = null;
    this.hasSavedSpec = false;
    this.codexImportedFromDisk = false;
    this.lastCodexSyncReport = null;
  }

  _createBackupStore(machineId = this.activeMachine) {
    const hostSlug = machineBackupSlug(machineId);
    if (this.backupStore) {
      return this.backupStore.forHost(hostSlug);
    }
    return this.localStoragePorts ? createBackupStore(this.localStoragePorts, { hostSlug }) : null;
  }

  _resetRealTest() {
    this._realTestSeq += 1;
    this.realTestResult = null;
    this.realTestViewMode = "sim";
  }

  isActiveMachineLocal() {
    return isLocalMachine(this.activeMachine);
  }

  isRealTestStaleForWidth() {
    return Boolean(
      this.realTestResult &&
        !this.realTestResult.running &&
        this.realTestResult.ok &&
        Number.isFinite(this.realTestResult.capturedColumns) &&
        this.realTestResult.capturedColumns !== this.previewColumns
    );
  }

  getBackupHostSlug(machineId = this.activeMachine) {
    return machineId === this.activeMachine && this.backupStore
      ? this.backupStore.hostSlug
      : machineBackupSlug(machineId);
  }

  getActiveMachineDescriptor() {
    return this.machines.find((m) => normalizeMachineId(m.id) === this.activeMachine) || this.machines[0] || null;
  }

  isTargetMachineReady() {
    return this.machineStatus === "ready";
  }

  // `action` names a `machineAction.*` catalog key. The thrown Error keeps an English
  // message for logs; `err.i18n` carries the descriptor the view renders.
  assertTargetMachineReady(action = "perform") {
    if (this.isTargetMachineReady()) return;
    const reason =
      this.machineError ||
      formatMachineUnavailableMessage(this.activeMachine || "remote", this.machineStatus);
    const message = msg("error.cannotAction", { action: msg(`machineAction.${action}`), reason });
    const err = new Error(localizeMessage("en", message));
    err.i18n = message;
    throw err;
  }

  emit() {
    if (typeof this.onChange === "function") this.onChange(this);
  }

  isDirty() {
    return serializeSpecForComparison(this.spec) !== this.persistedSnapshot;
  }

  getTargetDescriptors() {
    return listTargetDescriptors();
  }

  canResetTarget(targetId) {
    const adapter = getAdapter(targetId);
    if (!adapter || typeof adapter.canReset !== "function") return false;
    const inspection = this.inspections[targetId];
    const hasOriginalBackup = Boolean(this.backupSummaries?.[targetId]?.hasOriginal);
    return adapter.canReset(inspection, hasOriginalBackup);
  }

  isHydrating() {
    return Boolean(this.hydrating);
  }

  setMachines(machines) {
    this.machines = Array.isArray(machines) && machines.length > 0 ? machines : mergeMachineList([], []);
    this.emit();
    return this.machines;
  }

  setSnapshotsDrawerOpen(open) {
    const next = Boolean(open);
    if (this.snapshotsDrawerOpen === next) return;
    this.snapshotsDrawerOpen = next;
    this.emit();
  }

  toggleSnapshotsDrawer() {
    this.setSnapshotsDrawerOpen(!this.snapshotsDrawerOpen);
    return this.snapshotsDrawerOpen;
  }

  getApplyModalDescriptor(options = {}) {
    if (!this.applyModal) return null;
    return describeApplyTransaction(this.applyModal, {
      descriptors: this.getTargetDescriptors(),
      inspections: this.inspections,
      ...options,
    });
  }

  getActiveTargetId() {
    return this.activeTab === "shared" ? "claude" : this.activeTab;
  }

  isEditingTargetOverride() {
    if (this.activeTab === "shared" || this.activeTab === "codex") return false;
    const t = this.spec.targets?.[this.activeTab];
    return Boolean(t && t.inheritShared === false && t.override);
  }

  getActiveProfile() {
    return resolveEffectiveProfile(this.spec, this.activeTab);
  }

  getMutableProfile() {
    if (this.isEditingTargetOverride()) {
      return this.spec.targets[this.activeTab].override;
    }
    return this.spec.shared;
  }

  ensureValidSelection() {
    const profile = this.getActiveProfile();
    if (!profile.rows.length) {
      this.selectedRowIndex = 0;
      this.selectedSegmentId = null;
      return;
    }
    if (this.selectedRowIndex >= profile.rows.length) {
      this.selectedRowIndex = profile.rows.length - 1;
    }
    if (this.selectedRowIndex < 0) this.selectedRowIndex = 0;
    if (this.selectedSegmentId) {
      const found = this.findSelectedSegment();
      if (found) return;
    }
    const row = profile.rows[this.selectedRowIndex];
    const first = row.left[0] || row.right[0] || null;
    this.selectedSegmentId = first ? first.id : null;
  }

  findSelectedSegment() {
    const profile = this.getActiveProfile();
    for (let rIdx = 0; rIdx < profile.rows.length; rIdx += 1) {
      const row = profile.rows[rIdx];
      for (const side of ["left", "right"]) {
        const idx = row[side].findIndex((s) => s.id === this.selectedSegmentId);
        if (idx !== -1) {
          return { rowIndex: rIdx, side, index: idx, segment: row[side][idx] };
        }
      }
    }
    return null;
  }

  async refreshMachines() {
    if (this.listMachinesFn) {
      try {
        const list = await this.listMachinesFn();
        if (Array.isArray(list) && list.length > 0) {
          this.machines = list;
        } else {
          this.machines = mergeMachineList([], []);
        }
      } catch {
        // Keep last known machine list if discovery temporarily fails
      }
    }

    if (isLocalMachine(this.activeMachine)) {
      this.machineStatus = "ready";
      this.machineError = null;
    } else {
      const desc = this.getActiveMachineDescriptor();
      if (!desc) {
        this.machineStatus = "unreachable";
        this.machineError = formatMachineUnavailableMessage(
          this.activeMachine,
          "unreachable",
          "Machine is no longer registered."
        );
      } else if (desc.state === "connected") {
        // Only promote to ready if target ports already have a resolved home for this machine
        if (this.ports?.machine === this.activeMachine && this.ports?.home?.()) {
          this.machineStatus = "ready";
          this.machineError = null;
        }
      } else {
        this.machineStatus = desc.state;
        this.machineError = formatMachineUnavailableMessage(this.activeMachine, desc.state, desc.why);
      }
    }

    this.emit();
    return this.machines;
  }

  async _loadBackupsAndSnapshots(backupStore, seq) {
    if (!backupStore) return false;
    try {
      const [summaries, snapshots] = await Promise.all([
        backupStore.getAllBackupSummaries(),
        backupStore.listSnapshots(),
      ]);
      if (seq !== this._hydrationSeq) return false;
      this.backupSummaries = summaries;
      this.snapshots = snapshots;
      return true;
    } catch {
      // Keep prior backup/snapshot lists if local storage cannot be read
      return false;
    }
  }

  async _inspectAllTargets(targetPorts, seq) {
    const nextInspections = {};
    for (const adapter of listAdapters()) {
      try {
        nextInspections[adapter.id] = await adapter.inspect(targetPorts);
      } catch (err) {
        nextInspections[adapter.id] = {
          target: adapter.id,
          adoptionState: "error",
          error: err?.message || String(err),
        };
      }
      if (seq !== this._hydrationSeq) return null;
    }
    return nextInspections;
  }

  async _finishOfflineHydration({ seq, machineId, status, error, resetDraft, backupStore }) {
    this.machineStatus = status;
    this.machineError = error;
    this.inspections = {};
    if (resetDraft) {
      this.spec = createDefaultSpec();
      this.hasSavedSpec = false;
      this.codexImportedFromDisk = false;
      this.persistedSnapshot = serializeSpecForComparison(this.spec);
      this.ensureValidSelection();
    }
    await this._loadBackupsAndSnapshots(backupStore, seq);
    if (seq !== this._hydrationSeq) return { ok: false, cancelled: true };
    this.hydrated = true;
    this.hydrating = false;
    this.emit();
    return { ok: false, machine: machineId, status: this.machineStatus, error: this.machineError };
  }

  async _hydrateHostWithSeq(seq, machineId, { resetDraft = false, skipListMachines = false } = {}) {
    const isStale = () => seq !== this._hydrationSeq;
    const backupStore = this._createBackupStore(machineId);

    if (!skipListMachines && this.listMachinesFn) {
      try {
        const list = await this.listMachinesFn();
        if (isStale()) return { ok: false, cancelled: true };
        if (Array.isArray(list) && list.length > 0) {
          this.machines = list;
        }
      } catch {
        // Non-fatal: continue with cached list
      }
    }

    if (isStale()) return { ok: false, cancelled: true };

    // If targeting a remote machine whose known status is not connected, surface status cleanly
    // and still load local backups + global snapshots so recovery records stay readable.
    if (!isLocalMachine(machineId)) {
      const desc = this.machines.find((m) => normalizeMachineId(m.id) === machineId) || null;
      if (desc && desc.state !== "connected") {
        return this._finishOfflineHydration({
          seq,
          machineId,
          status: desc.state,
          error: formatMachineUnavailableMessage(machineId, desc.state, desc.why),
          resetDraft,
          backupStore,
        });
      }
    }

    // Resolve target HostPorts (Local or Remote)
    let targetPorts = this.ports;
    if (isLocalMachine(machineId)) {
      if (this.createTargetPorts) {
        targetPorts = await this.createTargetPorts(null);
      } else {
        targetPorts = this.localStoragePorts || this.ports;
      }
      if (isStale()) return { ok: false, cancelled: true };
    } else {
      this.machineStatus = "loading";
      this.machineError = null;
      this.emit();
      try {
        if (this.createTargetPorts) {
          targetPorts = await this.createTargetPorts(machineId);
        } else if (!targetPorts || targetPorts.machine !== machineId) {
          throw new Error(`No remote HostPorts factory configured for machine "${machineId}".`);
        }
        if (typeof targetPorts?.resolveRemoteHome === "function") {
          await targetPorts.resolveRemoteHome();
        }
      } catch (err) {
        if (isStale()) return { ok: false, cancelled: true };
        return this._finishOfflineHydration({
          seq,
          machineId,
          status: "unreachable",
          error: err?.message || formatMachineUnavailableMessage(machineId, "unreachable"),
          resetDraft,
          backupStore,
        });
      }
      if (isStale()) return { ok: false, cancelled: true };
    }

    this.ports = targetPorts;

    // Load spec.json from target host
    let nextSpec = resetDraft ? createDefaultSpec() : this.spec;
    let hasSavedSpec = false;
    let parseWarning = null;
    if (targetPorts?.appHome?.()) {
      const paths = editorDataPaths(targetPorts.appHome());
      let rawSpec = null;
      try {
        rawSpec = await targetPorts.readTextFile(paths.specPath);
      } catch {
        rawSpec = null;
      }
      if (isStale()) return { ok: false, cancelled: true };
      if (rawSpec && rawSpec.trim()) {
        try {
          const parsed = JSON.parse(rawSpec);
          nextSpec = normalizeSpec(parsed);
          hasSavedSpec = true;
        } catch {
          nextSpec = createDefaultSpec();
          parseWarning = {
            level: "warning",
            text: msg("notice.specParseFailed"),
          };
        }
      }
    }

    // Inspect all 4 target CLIs on targetPorts
    const nextInspections = await this._inspectAllTargets(targetPorts, seq);
    if (!nextInspections) return { ok: false, cancelled: true };

    // Load host-scoped local backups & global local snapshots
    await this._loadBackupsAndSnapshots(backupStore, seq);
    if (isStale()) return { ok: false, cancelled: true };

    this.spec = nextSpec;
    this.hasSavedSpec = hasSavedSpec;
    this.codexImportedFromDisk = false;
    this.inspections = nextInspections;
    if (parseWarning) {
      this.notice = parseWarning;
    }
    if (!this.hasSavedSpec) {
      this.applyCodexInspectionImport({ markClean: true });
    }
    this.persistedSnapshot = serializeSpecForComparison(this.spec);
    this.machineStatus = "ready";
    this.machineError = null;
    this.ensureValidSelection();
    this.hydrated = true;
    this.hydrating = false;
    this.emit();
    return { ok: true, machine: machineId, status: "ready" };
  }

  async hydrateOnce(selectInitialMachine = null) {
    if (this.hydrating && this.hydratePromise) return this.hydratePromise;
    this.hydrating = true;
    const run = (async () => {
      try {
        if (this.listMachinesFn) {
          const discovered = await this.listMachinesFn();
          this.setMachines(discovered);
        }
        const initialMachine =
          typeof selectInitialMachine === "function" ? selectInitialMachine(this.machines) : null;
        if (initialMachine) {
          return await this.switchMachine(initialMachine, { skipListMachines: true });
        }
        const seq = ++this._hydrationSeq;
        return await this._hydrateHostWithSeq(seq, this.activeMachine, {
          resetDraft: false,
          skipListMachines: true,
        });
      } catch {
        const seq = ++this._hydrationSeq;
        return await this._hydrateHostWithSeq(seq, this.activeMachine, {
          resetDraft: false,
          skipListMachines: true,
        });
      } finally {
        if (this.hydratePromise === run) {
          this.hydrating = false;
          this.hydratePromise = null;
          this.emit();
        }
      }
    })();
    this.hydratePromise = run;
    return run;
  }

  async hydrate({ skipListMachines = false } = {}) {
    if (this.hydrating && this.hydratePromise) return this.hydratePromise;
    this.hydrating = true;
    const seq = ++this._hydrationSeq;
    const targetMachine = this.activeMachine;
    const run = (async () => {
      try {
        return await this._hydrateHostWithSeq(seq, targetMachine, { resetDraft: false, skipListMachines });
      } finally {
        if (seq === this._hydrationSeq) {
          this.hydrating = false;
          this.hydratePromise = null;
          this.emit();
        }
      }
    })();
    this.hydratePromise = run;
    return run;
  }

  async switchMachine(machineId, { skipListMachines = false } = {}) {
    const nextMachine = normalizeMachineId(machineId);
    const seq = ++this._hydrationSeq;
    this.activeMachine = nextMachine;
    this.backupStore = this._createBackupStore(nextMachine);
    this.applyModal = null;
    this.lastRestoreReport = null;
    this.lastCodexSyncReport = null;
    this._resetRealTest();
    this.hydrating = true;
    this.notice = null;
    this.emit();

    const run = (async () => {
      try {
        return await this._hydrateHostWithSeq(seq, nextMachine, { resetDraft: true, skipListMachines });
      } finally {
        if (seq === this._hydrationSeq) {
          this.hydrating = false;
          this.hydratePromise = null;
          this.emit();
        }
      }
    })();
    this.hydratePromise = run;
    return run;
  }

  async waitForHydration() {
    if (this.hydrated && !this.hydrating) return;
    if (this.hydratePromise) {
      await this.hydratePromise;
      if (this.hydrated) return;
    }
    await this.hydrate();
  }

  async refreshInspections() {
    if (!this.isTargetMachineReady()) {
      return this.inspections;
    }
    const seq = this._hydrationSeq;
    const nextInspections = await this._inspectAllTargets(this.ports, seq);
    if (!nextInspections) return this.inspections;
    this.inspections = nextInspections;
    this.emit();
    return this.inspections;
  }

  setActiveTab(tabId) {
    this.activeTab = tabId;
    this.previewScenarioId = getMockScenarioForTarget(this.getActiveTargetId(), this.previewScenarioId).id;
    this._resetRealTest();
    if (tabId === "codex" && !this.hasSavedSpec && !this.codexImportedFromDisk) {
      this.applyCodexInspectionImport({ markClean: !this.isDirty() });
    }
    this.ensureValidSelection();
    this.emit();
  }

  setPreviewColumns(cols) {
    const n = Number(cols);
    if (!Number.isFinite(n)) return;
    const clamped = clampPreviewColumns(n, {
      minCols: MIN_PREVIEW_COLUMNS,
      maxCols: MAX_PREVIEW_COLUMNS,
    });
    if (clamped !== this.previewColumns) {
      this.previewColumns = clamped;
      this.emit();
    }
  }

  setPreviewScenario(scenarioId) {
    this.previewScenarioId = getMockScenarioForTarget(this.getActiveTargetId(), scenarioId).id;
    this._resetRealTest();
    this.emit();
  }

  clearRealTest() {
    this._resetRealTest();
    this.emit();
  }

  setRealTestViewMode(mode) {
    if (mode === "sim" || mode === "live") {
      this.realTestViewMode = mode;
      this.emit();
    }
  }

  setNotice(level, text) {
    this.notice = text ? { level, text } : null;
    this.emit();
  }

  loadPreset(presetId) {
    const profile = createPresetProfile(presetId);
    if (this.isEditingTargetOverride()) {
      this.spec.targets[this.activeTab].override = profile;
    } else {
      this.spec.shared = profile;
    }
    this.selectedRowIndex = 0;
    this.selectedSegmentId = profile.rows[0]?.left[0]?.id ?? null;
    this._resetRealTest();
    this.notice = { level: "info", text: msg("notice.presetLoaded", { preset: msg(`preset.${presetId}.label`) }) };
    this.emit();
  }

  addRow() {
    const profile = this.getMutableProfile();
    if (profile.rows.length >= MAX_ROWS) return null;
    const row = { id: makeId("row"), left: [], right: [] };
    profile.rows.push(row);
    this.selectedRowIndex = profile.rows.length - 1;
    this._resetRealTest();
    this.emit();
    return row;
  }

  removeRow(rowIndex) {
    const profile = this.getMutableProfile();
    if (profile.rows.length <= MIN_ROWS) return false;
    if (rowIndex < 0 || rowIndex >= profile.rows.length) return false;
    profile.rows.splice(rowIndex, 1);
    this.ensureValidSelection();
    this._resetRealTest();
    this.emit();
    return true;
  }

  selectRow(rowIndex) {
    const profile = this.getActiveProfile();
    if (rowIndex < 0 || rowIndex >= profile.rows.length) return;
    this.selectedRowIndex = rowIndex;
    this.emit();
  }

  selectSegment(rowIndex, segmentId) {
    this.selectedRowIndex = rowIndex;
    this.selectedSegmentId = segmentId;
    this.emit();
  }

  addSegment(rowIndex, side, type) {
    const profile = this.getMutableProfile();
    const row = profile.rows[rowIndex] || profile.rows[this.selectedRowIndex] || profile.rows[0];
    if (!row) return null;
    const list = side === "right" ? row.right : row.left;
    const seg = createSegment(type);
    list.push(seg);
    this.selectedRowIndex = profile.rows.indexOf(row);
    this.selectedSegmentId = seg.id;
    this._resetRealTest();
    this.emit();
    return seg;
  }

  insertSegmentAt(rowIndex, side, slotIndex, type) {
    const profile = this.getMutableProfile();
    const row = profile.rows[rowIndex] || profile.rows[this.selectedRowIndex] || profile.rows[0];
    if (!row) return null;
    const list = side === "right" ? row.right : row.left;
    const seg = createSegment(type);
    const idx =
      slotIndex === null || slotIndex === undefined || !Number.isFinite(Number(slotIndex))
        ? list.length
        : Math.max(0, Math.min(list.length, Math.floor(Number(slotIndex))));
    list.splice(idx, 0, seg);
    this.selectedRowIndex = profile.rows.indexOf(row);
    this.selectedSegmentId = seg.id;
    this._resetRealTest();
    this.emit();
    return seg;
  }

  toggleSegment(rowIndex, side, segmentId) {
    const profile = this.getMutableProfile();
    const row = profile.rows[rowIndex];
    const list = row?.[side === "right" ? "right" : "left"];
    const seg = list?.find((s) => s.id === segmentId);
    if (!seg) return false;
    seg.enabled = !seg.enabled;
    this._resetRealTest();
    this.emit();
    return true;
  }

  removeSegment(rowIndex, side, segmentId) {
    const profile = this.getMutableProfile();
    const row = profile.rows[rowIndex];
    const list = row?.[side === "right" ? "right" : "left"];
    if (!list) return false;
    const idx = list.findIndex((s) => s.id === segmentId);
    if (idx === -1) return false;
    list.splice(idx, 1);
    if (this.selectedSegmentId === segmentId) {
      const next = list[idx] || list[idx - 1] || row.left[0] || row.right[0] || null;
      this.selectedSegmentId = next ? next.id : null;
    }
    this._resetRealTest();
    this.emit();
    return true;
  }

  moveSegment(rowIndex, side, segmentId, direction) {
    const profile = this.getMutableProfile();
    const row = profile.rows[rowIndex];
    const list = row?.[side === "right" ? "right" : "left"];
    if (!list) return false;
    const idx = list.findIndex((s) => s.id === segmentId);
    const targetIdx = idx + (direction < 0 ? -1 : 1);
    if (idx === -1 || targetIdx < 0 || targetIdx >= list.length) return false;
    const [item] = list.splice(idx, 1);
    list.splice(targetIdx, 0, item);
    this._resetRealTest();
    this.emit();
    return true;
  }

  swapSegmentSide(rowIndex, fromSide, segmentId) {
    const profile = this.getMutableProfile();
    const row = profile.rows[rowIndex];
    if (!row) return false;
    const src = row[fromSide === "right" ? "right" : "left"];
    const dst = row[fromSide === "right" ? "left" : "right"];
    const idx = src.findIndex((s) => s.id === segmentId);
    if (idx === -1) return false;
    const [item] = src.splice(idx, 1);
    dst.push(item);
    this._resetRealTest();
    this.emit();
    return true;
  }

  moveSegmentRow(rowIndex, side, segmentId, rowDelta) {
    const profile = this.getMutableProfile();
    const targetRow = rowIndex + (rowDelta < 0 ? -1 : 1);
    if (targetRow < 0 || targetRow >= profile.rows.length) return false;
    return this.moveSegmentToSlot(rowIndex, side, segmentId, targetRow, side, null);
  }

  moveSegmentToSlot(fromRow, fromSide, segmentId, toRow, toSide, toIndex = null) {
    const profile = this.getMutableProfile();
    const srcRow = profile.rows[fromRow];
    const dstRow = profile.rows[toRow];
    if (!srcRow || !dstRow) return false;
    const srcKey = fromSide === "right" ? "right" : "left";
    const dstKey = toSide === "right" ? "right" : "left";
    const srcList = srcRow[srcKey];
    const dstList = dstRow[dstKey];
    const srcIdx = srcList.findIndex((s) => s.id === segmentId);
    if (srcIdx === -1) return false;

    const sameList = srcList === dstList;
    let targetIdx = toIndex === null || toIndex === undefined ? dstList.length : Math.max(0, Math.min(dstList.length, toIndex));
    if (sameList && (targetIdx === srcIdx || targetIdx === srcIdx + 1)) {
      return false;
    }

    const [item] = srcList.splice(srcIdx, 1);
    if (sameList && targetIdx > srcIdx) {
      targetIdx -= 1;
    }
    targetIdx = Math.max(0, Math.min(dstList.length, targetIdx));
    dstList.splice(targetIdx, 0, item);
    this.selectedRowIndex = toRow;
    this.selectedSegmentId = item.id;
    this._resetRealTest();
    this.emit();
    return true;
  }

  updateSegment(rowIndex, segmentId, patch) {
    const profile = this.getMutableProfile();
    const row = profile.rows[rowIndex];
    if (!row) return false;
    const seg = [...row.left, ...row.right].find((s) => s.id === segmentId);
    if (!seg) return false;
    if (patch.color !== undefined) seg.color = patch.color;
    if (patch.bg !== undefined) seg.bg = patch.bg;
    if (patch.bold !== undefined) seg.bold = Boolean(patch.bold);
    if (patch.dim !== undefined) seg.dim = Boolean(patch.dim);
    if (patch.prefix !== undefined) seg.prefix = String(patch.prefix);
    if (patch.hideWhenEmpty !== undefined) seg.hideWhenEmpty = Boolean(patch.hideWhenEmpty);
    if (patch.enabled !== undefined) seg.enabled = Boolean(patch.enabled);
    if (patch.thresholds !== undefined) {
      if (!patch.thresholds) {
        seg.thresholds = null;
      } else {
        const merged = { ...(seg.thresholds || {}), ...patch.thresholds };
        if (typeof merged.warn === "number" && typeof merged.crit === "number" && merged.warn > merged.crit) {
          if (patch.thresholds.warn !== undefined && patch.thresholds.crit === undefined) {
            merged.crit = merged.warn;
          } else if (patch.thresholds.crit !== undefined && patch.thresholds.warn === undefined) {
            merged.warn = merged.crit;
          } else {
            merged.warn = merged.crit;
          }
        }
        seg.thresholds = merged;
      }
    }
    if (patch.options && typeof patch.options === "object") {
      seg.options = { ...(seg.options || {}), ...patch.options };
    }
    this._resetRealTest();
    this.emit();
    return true;
  }

  setSplitDivider(style) {
    const valid = sanitizeSplitDividerStyle(style);
    if (!valid) return false;
    const profile = this.getMutableProfile();
    profile.splitDivider = valid;
    if (valid === "custom" && !profile.splitDividerChar) {
      profile.splitDividerChar = DEFAULT_CUSTOM_DIVIDER_CHAR;
    }
    this._resetRealTest();
    this.emit();
    return true;
  }

  setSplitDividerChar(ch) {
    const profile = this.getMutableProfile();
    profile.splitDividerChar = sanitizeSplitDividerChar(ch);
    this._resetRealTest();
    this.emit();
    return true;
  }

  updateProfileStyle(patch) {
    const profile = this.getMutableProfile();
    if (patch.separator) profile.separator = patch.separator;
    if (patch.barStyle) profile.barStyle = patch.barStyle;
    if (patch.colorMode) profile.colorMode = patch.colorMode;
    if (patch.splitDivider !== undefined) {
      const valid = sanitizeSplitDividerStyle(patch.splitDivider);
      if (valid) profile.splitDivider = valid;
    }
    if (patch.splitDividerChar !== undefined) {
      profile.splitDividerChar = sanitizeSplitDividerChar(patch.splitDividerChar);
    }
    this._resetRealTest();
    this.emit();
  }

  setTargetInheritShared(targetId, inheritShared) {
    const target = this.spec.targets?.[targetId];
    if (!target || targetId === "codex") return;
    target.inheritShared = Boolean(inheritShared);
    if (!target.inheritShared && !target.override) {
      target.override = cloneSpec(this.spec.shared);
    }
    this.ensureValidSelection();
    this._resetRealTest();
    this.emit();
  }

  updateTargetNative(targetId, patch) {
    const target = this.spec.targets?.[targetId];
    const adapter = getAdapter(targetId);
    if (!target || !target.native || !adapter || typeof adapter.normalizeNativeOptions !== "function") {
      return;
    }
    target.native = adapter.normalizeNativeOptions(patch, target.native);
    this._resetRealTest();
    this.emit();
  }

  applyCodexInspectionImport({ markClean = false } = {}) {
    const codexInspect = this.inspections.codex;
    if (!codexInspect || codexInspect.adoptionState === "error") return false;
    if (!codexInspect.hasStatusLineKey && !codexInspect.hasUseColorsKey) return false;
    this.spec.targets.codex = {
      useColors: codexInspect.useColors !== false,
      items: Array.isArray(codexInspect.items) ? [...codexInspect.items] : [...CODEX_DEFAULT_ITEMS],
    };
    this.codexImportedFromDisk = true;
    if (markClean) {
      this.persistedSnapshot = serializeSpecForComparison(this.spec);
    }
    return true;
  }

  importCodexFromDisk() {
    const imported = this.applyCodexInspectionImport({ markClean: false });
    if (imported) {
      this.lastCodexSyncReport = null;
      this.notice = { level: "info", text: msg("notice.codexImported") };
      this.emit();
    }
    return imported;
  }

  toggleCodexItem(rawId) {
    const canonical = resolveCodexItemId(rawId);
    if (!canonical) return false;
    const list = this.spec.targets.codex.items;
    const idx = list.indexOf(canonical);
    if (idx !== -1) {
      list.splice(idx, 1);
    } else {
      list.push(canonical);
    }
    this.lastCodexSyncReport = null;
    this.emit();
    return true;
  }

  moveCodexItem(rawId, direction) {
    const canonical = resolveCodexItemId(rawId);
    if (!canonical) return false;
    const list = this.spec.targets.codex.items;
    const idx = list.indexOf(canonical);
    const targetIdx = idx + (direction < 0 ? -1 : 1);
    if (idx === -1 || targetIdx < 0 || targetIdx >= list.length) return false;
    const [item] = list.splice(idx, 1);
    list.splice(targetIdx, 0, item);
    this.emit();
    return true;
  }

  setCodexUseColors(useColors) {
    this.spec.targets.codex.useColors = Boolean(useColors);
    this.emit();
  }

  resetCodexItemsToDefault() {
    this.spec.targets.codex.items = [...CODEX_DEFAULT_ITEMS];
    this.lastCodexSyncReport = null;
    this.notice = { level: "info", text: msg("notice.codexDefaultsLoaded") };
    this.emit();
  }

  syncSharedToCodex() {
    const report = mapSharedProfileToCodex(this.spec.shared);
    this.spec.targets.codex.items = [...report.items];
    this.lastCodexSyncReport = report;
    const skippedCount = report.skippedSegments.length;
    const summary = skippedCount > 0
      ? msg("notice.codexSyncedSkipped", { count: report.mapped.length, skipped: skippedCount })
      : msg("notice.codexSynced", { count: report.mapped.length });
    this.notice = { level: "info", text: summary };
    this.emit();
    return report;
  }

  dismissCodexSyncReport() {
    this.lastCodexSyncReport = null;
    this.emit();
  }

  getPreviewProjection(options = {}) {
    return buildTargetPreviewProjection(
      this.spec,
      this.getActiveTargetId(),
      this.previewScenarioId,
      {
        columns: this.previewColumns,
        ...(options.now !== undefined ? { now: options.now } : {}),
      }
    );
  }

  async refreshBackupsAndSnapshots() {
    const seq = this._hydrationSeq;
    await this._loadBackupsAndSnapshots(this.backupStore, seq);
    if (seq !== this._hydrationSeq) {
      return { backupSummaries: this.backupSummaries, snapshots: this.snapshots };
    }
    this.emit();
    return { backupSummaries: this.backupSummaries, snapshots: this.snapshots };
  }

  async openSnapshotsDrawer() {
    this.snapshotsDrawerOpen = true;
    this.emit();
    if (this.isTargetMachineReady()) {
      await this.refreshInspections();
    }
    await this.refreshBackupsAndSnapshots();
    return { backupSummaries: this.backupSummaries, snapshots: this.snapshots };
  }

  closeSnapshotsDrawer() {
    this.snapshotsDrawerOpen = false;
    this.emit();
  }

  _applyLoadedSnapshotDraft(loaded) {
    this.spec = normalizeSpec(cloneSpec(loaded.spec));
    this.selectedRowIndex = 0;
    this.selectedSegmentId = this.getActiveProfile()?.rows?.[0]?.left?.[0]?.id ?? null;
    this.ensureValidSelection();
    this._resetRealTest();
  }

  async saveNamedSnapshot({ name, note = "" } = {}) {
    if (!this.hydrated) {
      throw new Error("Cannot save Snapshot before initial hydration completes.");
    }
    if (this.snapshotBusy) {
      return null;
    }
    this.snapshotBusy = true;
    try {
      const saved = await this.backupStore.saveSnapshot({
        name,
        note,
        spec: this.spec,
      });
      await this.refreshBackupsAndSnapshots();
      this.notice = {
        level: "success",
        text: msg("notice.snapshotSaved", { name: saved.name }),
      };
      this.emit();
      return saved;
    } finally {
      this.snapshotBusy = false;
    }
  }

  async loadSnapshotIntoDraft(snapshotId) {
    const loaded = await this.backupStore.loadSnapshot(snapshotId);
    if (!loaded) {
      const notFound = msg("notice.snapshotNotFound", { id: snapshotId });
      this.notice = { level: "error", text: notFound };
      this.emit();
      return { ok: false, error: notFound };
    }
    this._applyLoadedSnapshotDraft(loaded);
    this.notice = {
      level: "info",
      text: msg("notice.snapshotLoaded", { name: loaded.name }),
    };
    this.emit();
    return { ok: true, snapshot: loaded };
  }

  async deleteNamedSnapshot(snapshotId) {
    if (!this.hydrated) {
      throw new Error("Cannot delete Snapshot before initial hydration completes.");
    }
    if (this.snapshotBusy) {
      return { ok: false, error: msg("error.snapshotBusy") };
    }
    this.snapshotBusy = true;
    try {
      const existing = this.snapshots.find((s) => s.id === snapshotId);
      const res = await this.backupStore.deleteSnapshot(snapshotId);
      await this.refreshBackupsAndSnapshots();
      this.notice = {
        level: "info",
        text: msg("notice.snapshotDeleted", { name: existing?.name || snapshotId }),
      };
      this.emit();
      return { ok: true, ...res };
    } finally {
      this.snapshotBusy = false;
    }
  }

  defaultApplyTargets() {
    if (this.activeTab !== "shared" && getAdapter(this.activeTab)) {
      return [this.activeTab];
    }
    const managed = TARGET_IDS.filter((id) => {
      const st = this.inspections[id]?.adoptionState;
      return st === "managed" || st === "conflict";
    });
    if (managed.length > 0) return managed;
    return ["claude", "antigravity", "pi"];
  }

  async _openTransactionModal({ mode, targetId = null, selectedTargets = null, snapshot = null }) {
    this.assertTargetMachineReady(READY_ACTION_BY_MODE[mode] || "perform");
    const seq = this._hydrationSeq;
    const tx = await planApplyTransaction({
      mode,
      ports: this.ports,
      backupStore: this.backupStore,
      spec: this.spec,
      targetId,
      selectedTargets,
      snapshot,
      getAdapter,
      listAdapters,
    });
    if (seq !== this._hydrationSeq) return null;
    this.applyModal = tx;
    this.emit();
    return this.applyModal;
  }

  async _refreshActiveModal(selectedTargets = undefined) {
    if (!this.applyModal || this.applyModal.busy) return null;
    const seq = this._hydrationSeq;
    const modalRef = this.applyModal;
    const nextTx = await refreshApplyTransaction({
      transaction: modalRef,
      ports: this.ports,
      backupStore: this.backupStore,
      spec: this.spec,
      selectedTargets,
      getAdapter,
      listAdapters,
    });
    if (seq !== this._hydrationSeq || !this.applyModal || this.applyModal !== modalRef) {
      return null;
    }
    this.applyModal = nextTx;
    this.emit();
    return this.applyModal;
  }

  async openRestoreAndApplySnapshot(snapshotId, targetIds = null) {
    this.assertTargetMachineReady("applySnapshot");
    const seq = this._hydrationSeq;
    const loaded = await this.backupStore.loadSnapshot(snapshotId);
    if (seq !== this._hydrationSeq) return null;
    if (!loaded) {
      const message = msg("notice.snapshotNotFound", { id: snapshotId });
      const err = new Error(localizeMessage("en", message));
      err.i18n = message;
      throw err;
    }
    this._applyLoadedSnapshotDraft(loaded);

    await this.refreshInspections();
    if (seq !== this._hydrationSeq) return null;
    let selectedTargets;
    if (Array.isArray(targetIds) && targetIds.length > 0) {
      selectedTargets = TARGET_IDS.filter((id) => targetIds.includes(id));
    } else {
      const managed = TARGET_IDS.filter((id) => this.inspections[id]?.adoptionState === "managed");
      selectedTargets = managed.length > 0 ? managed : [this.getActiveTargetId()];
    }

    return this._openTransactionModal({
      mode: "snapshot-apply",
      snapshot: loaded,
      selectedTargets,
    });
  }

  async toggleApplyTarget(targetId) {
    if (
      !this.applyModal ||
      (this.applyModal.mode !== "apply" && this.applyModal.mode !== "snapshot-apply") ||
      this.applyModal.busy
    ) {
      return null;
    }
    if (!TARGET_IDS.includes(targetId)) return null;
    const current = new Set(this.applyModal.selectedTargets || []);
    if (current.has(targetId)) current.delete(targetId);
    else current.add(targetId);
    const nextTargets = TARGET_IDS.filter((id) => current.has(id));
    return this._refreshActiveModal(nextTargets);
  }

  async openUndoLastApplyModal(targetId = null) {
    return this._openTransactionModal({
      mode: "undo",
      targetId: targetId || this.getActiveTargetId(),
    });
  }

  async openRestoreOriginalModal(targetId = null) {
    return this._openTransactionModal({
      mode: "restore-original",
      targetId: targetId || this.getActiveTargetId(),
    });
  }

  async openResetTargetModal(targetId = null) {
    return this._openTransactionModal({
      mode: "reset",
      targetId: targetId || this.getActiveTargetId(),
    });
  }

  async openRestoreAllOriginalsModal() {
    return this._openTransactionModal({ mode: "restore-all" });
  }

  async refreshApplyModal() {
    if (!this.applyModal || this.applyModal.busy) return null;
    this.assertTargetMachineReady(READY_ACTION_BY_MODE[this.applyModal.mode] || "perform");
    return this._refreshActiveModal();
  }

  async openApplyModal(targetId = null) {
    let selectedTargets;
    if (Array.isArray(targetId)) {
      selectedTargets = TARGET_IDS.filter((id) => targetId.includes(id));
    } else if (typeof targetId === "string" && targetId !== "shared" && getAdapter(targetId)) {
      selectedTargets = [targetId];
    } else {
      selectedTargets = this.defaultApplyTargets();
    }
    return this._openTransactionModal({ mode: "apply", selectedTargets });
  }

  closeApplyModal() {
    if (this.applyModal?.busy) return;
    this.applyModal = null;
    this.emit();
  }

  async confirmApply() {
    if (!this.hydrated) {
      throw new Error("Cannot apply before initial hydration completes.");
    }
    if (!this.isTargetMachineReady()) {
      return {
        ok: false,
        error:
          this.machineError ||
          formatMachineUnavailableMessage(this.activeMachine || "remote", this.machineStatus),
      };
    }
    if (!this.applyModal || !this.applyModal.plan) {
      return { ok: false, error: msg("error.noApplyPlan") };
    }
    if (this.applyModal.busy) {
      return { ok: false, error: msg("error.applyBusy") };
    }
    if (!this.applyModal.plan.canConfirm) {
      return {
        ok: false,
        error: this.applyModal.plan.errors?.length
          ? msg("common.list", { items: this.applyModal.plan.errors })
          : msg("error.planBlocked"),
      };
    }

    const seq = this._hydrationSeq;
    const ports = this.ports;
    const backupStore = this.backupStore;
    const activeTx = updateApplyTransaction(this.applyModal, {
      busy: true,
      error: null,
      casConflict: false,
      outcomes: null,
    });
    this.applyModal = activeTx;
    this.emit();

    const outcome = await executeApplyTransaction({
      transaction: activeTx,
      ports,
      backupStore,
      spec: this.spec,
      getAdapter,
      listAdapters,
      beforeWriteHook: this.beforeWriteHook,
      isCancelled: () => seq !== this._hydrationSeq,
    });

    if (outcome.cancelled || seq !== this._hydrationSeq) {
      return {
        ok: false,
        cancelled: true,
        ...(outcome.casConflict !== undefined ? { casConflict: outcome.casConflict } : {}),
        error: outcome.error || msg("error.hostChanged"),
      };
    }

    if (outcome.updatedInspections) {
      Object.assign(this.inspections, outcome.updatedInspections);
    }
    if (outcome.lastRestoreReport) {
      this.lastRestoreReport = outcome.lastRestoreReport;
    }
    if (outcome.savedSpec) {
      this.spec = normalizeSpec(outcome.savedSpec);
      this.persistedSnapshot = serializeSpecForComparison(this.spec);
    }
    if (outcome.ok || outcome.updatedInspections || outcome.savedSpec) {
      await this.refreshBackupsAndSnapshots();
      if (seq !== this._hydrationSeq) {
        return { ok: false, cancelled: true, error: msg("error.hostChanged") };
      }
    }

    if (outcome.ok) {
      this.applyModal = null;
      if (outcome.notice) this.notice = outcome.notice;
      this.emit();
      return outcome;
    }

    if (this.applyModal) {
      this.applyModal = updateApplyTransaction(this.applyModal, {
        busy: false,
        casConflict: Boolean(outcome.casConflict),
        outcomes: outcome.outcomes ?? null,
        error: outcome.error,
      });
    }
    if (outcome.notice) this.notice = outcome.notice;
    this.emit();
    return outcome;
  }

  async runRealTest(targetId = null) {
    const rtSeq = ++this._realTestSeq;
    const targetColumns = Number(this.previewColumns) || 120;
    if (!this.isTargetMachineReady()) {
      const offline =
        this.machineError ||
        formatMachineUnavailableMessage(this.activeMachine || "remote", this.machineStatus);
      this.realTestResult = {
        running: false,
        ok: false,
        exitCode: null,
        latencyMs: 0,
        stdout: "",
        stderr: "",
        spans: [],
        capturedColumns: targetColumns,
        error: offline,
      };
      this.realTestViewMode = "sim";
      this.emit();
      return this.realTestResult;
    }

    const seq = this._hydrationSeq;
    const requested = targetId || this.getActiveTargetId();
    const hadPreviousResult = Boolean(
      this.realTestResult && (!this.realTestResult.running || this.realTestResult.replacing)
    );
    if (requested !== "codex") {
      this.realTestResult = {
        running: true,
        replacing: hadPreviousResult,
        ok: false,
        exitCode: null,
        latencyMs: null,
        stdout: "",
        stderr: "",
        spans: [],
        capturedColumns: null,
        error: null,
      };
      this.emit();
    }
    const result = await runRealTestForTarget({
      ports: this.ports,
      spec: this.spec,
      targetId: requested,
      previewScenarioId: this.previewScenarioId,
      previewColumns: targetColumns,
    });
    if (seq !== this._hydrationSeq || rtSeq !== this._realTestSeq) {
      return result;
    }
    this.realTestResult = result;
    this.realTestViewMode = result?.ok ? "live" : "sim";
    this.emit();
    return this.realTestResult;
  }
}
