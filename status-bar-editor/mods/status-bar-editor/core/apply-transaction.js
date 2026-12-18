// GPUI-free Apply & Recovery Transaction lifecycle and declarative modal view-model.
// Single owner of all 6 Apply/Reset/Restore modes: planning, modal descriptors,
// confirmation execution, CAS conflict & partial-failure handling, and success copy.

import { contractHomePath } from "./host-scripts.js";
import { createTranslator, msg } from "./i18n.js";
import { adoptionStateLabel, adoptionStateTone } from "./ui-text.js";
import {
  TARGET_IDS,
  createBackupStore,
  executeRestoreAllOriginals,
  executeRestorePlan,
  planRestoreFromBackup,
} from "./backups.js";

export const APPLY_TRANSACTION_MODES = Object.freeze([
  "apply",
  "snapshot-apply",
  "undo",
  "restore-original",
  "reset",
  "restore-all",
]);

export const APPLY_FILE_ACTIONS = Object.freeze([
  "create",
  "write",
  "patch",
  "delete",
  "reset",
  "restore",
]);

const FILE_ACTION_SET = new Set(APPLY_FILE_ACTIONS);

function resolveFileActionTone(action) {
  if (action === "delete" || action === "reset") return "error";
  if (action === "patch" || action === "restore") return "warn";
  return "ok";
}

function formatFileActionLabel(action, tr) {
  const raw = String(action || "write");
  return (FILE_ACTION_SET.has(raw) ? tr(`apply.action.${raw}`) : raw).toUpperCase();
}

const CAS_CONFLICT_MESSAGE = msg("apply.error.casConflict");

// View-model text resolves through a translator `tr` (ADR 0006); the default is
// English so GPUI-free callers and tests read canonical copy.
const EN_TR = createTranslator("en");

function targetLabelOf(tx, tr) {
  return tx.plan?.targetLabel || tr("common.target");
}

const MODE_VIEW_BUILDERS = Object.freeze({
  undo(tx, tr) {
    const label = targetLabelOf(tx, tr);
    return {
      title: tr("apply.undo.title", { target: label }),
      subtitle: tr("apply.undo.subtitle"),
      badge: tr("apply.badge.preApplyBackup"),
      filesHeader: tr("apply.files.restoreOne"),
      confirmLabel: tr("apply.undo.confirm"),
      busyLabel: tr("apply.busy.restoring"),
      confirmTone: "primary",
      showTargetPicker: false,
      skippedSummary: null,
    };
  },

  "restore-original"(tx, tr) {
    const label = targetLabelOf(tx, tr);
    return {
      title: tr("apply.restoreOriginal.title", { target: label }),
      subtitle: tr("apply.restoreOriginal.subtitle"),
      badge: tx.plan?.backup?.existed === false ? tr("apply.badge.removeFile") : tr("apply.badge.originalBackup"),
      filesHeader: tr("apply.files.restoreOne"),
      confirmLabel: tr("apply.restoreOriginal.confirm"),
      busyLabel: tr("apply.busy.restoring"),
      confirmTone: "primary",
      showTargetPicker: false,
      skippedSummary: null,
    };
  },

  reset(tx, tr) {
    const label = targetLabelOf(tx, tr);
    return {
      title: tr("apply.reset.title", { target: label }),
      subtitle: tr("apply.reset.subtitle"),
      badge: tr("apply.badge.keepsOriginal"),
      filesHeader: tr("apply.files.resetOne"),
      confirmLabel: tr("apply.reset.confirm"),
      busyLabel: tr("apply.busy.resetting"),
      confirmTone: "danger",
      showTargetPicker: false,
      skippedSummary: null,
    };
  },

  "restore-all"(tx, tr) {
    const count = tx.plan?.actionablePlans?.length || 0;
    const skipped = tx.plan?.skippedTargets || [];
    const skippedSummary =
      skipped.length > 0
        ? tr("apply.restoreAll.skipped", {
            list: skipped
              .map((s) => tr("apply.restoreAll.skippedItem", { target: s.targetLabel, reason: tr.msg(s.reason) }))
              .join(" · "),
          })
        : null;
    return {
      title: tr("apply.restoreAll.title"),
      subtitle: tr("apply.restoreAll.subtitle"),
      badge: tr.count("apply.badge.targets", count),
      filesHeader: tr("apply.files.restoreMany"),
      confirmLabel: count > 0 ? tr.count("apply.restoreAll.confirmCount", count) : tr("apply.restoreAll.confirm"),
      busyLabel: tr("apply.busy.restoring"),
      confirmTone: "primary",
      showTargetPicker: false,
      skippedSummary,
    };
  },

  "snapshot-apply"(tx, tr) {
    const snapName = tx.snapshot?.name || tr("common.snapshot");
    const count = tx.selectedTargets?.length || 0;
    return {
      title: tr("apply.snapshot.title", { name: snapName }),
      subtitle: tr("apply.snapshot.subtitle"),
      badge: tr.count("apply.badge.targets", count),
      filesHeader: tr("apply.files.targetWrite"),
      confirmLabel: count > 0 ? tr.count("apply.confirmCount", count) : tr("apply.confirm"),
      busyLabel: tr("apply.busy.applying"),
      confirmTone: "primary",
      showTargetPicker: true,
      skippedSummary: null,
    };
  },

  apply(tx, tr) {
    const label = targetLabelOf(tx, tr);
    const selectedCount = tx.selectedTargets?.length ?? 1;
    if (selectedCount === 1) {
      const state = tx.plan?.inspection?.adoptionState || "default";
      return {
        title: tr("apply.single.title", { target: label }),
        subtitle: tr("apply.single.subtitle"),
        badge: adoptionStateLabel(tr, state),
        filesHeader: tr("apply.files.write"),
        confirmLabel: tr("apply.confirm"),
        busyLabel: tr("apply.busy.applying"),
        confirmTone: "primary",
        showTargetPicker: true,
        skippedSummary: null,
      };
    }
    return {
      title: tr("apply.multi.title"),
      subtitle: tr("apply.multi.subtitle"),
      badge: tr.count("apply.badge.targets", selectedCount),
      filesHeader: tr("apply.files.write"),
      confirmLabel: selectedCount > 0 ? tr.count("apply.confirmCount", selectedCount) : tr("apply.confirm"),
      busyLabel: tr("apply.busy.applying"),
      confirmTone: "primary",
      showTargetPicker: true,
      skippedSummary: null,
    };
  },
});

export function describeApplyTransaction(
  transaction,
  { homeDir = "", descriptors = [], inspections = {}, tr = EN_TR } = {}
) {
  if (!transaction || !transaction.plan) return null;
  const mode = APPLY_TRANSACTION_MODES.includes(transaction.mode) ? transaction.mode : "apply";
  const builder = MODE_VIEW_BUILDERS[mode] || MODE_VIEW_BUILDERS.apply;
  const base = builder(transaction, tr);
  const plan = transaction.plan;
  const diffHeaderPath = Number.isInteger(plan.summaryCount)
    ? tr.count("apply.badge.targets", plan.summaryCount)
    : plan.configPath
      ? contractHomePath(plan.configPath, homeDir)
      : base.title;
  const runtimeSummary = plan.runtimePath
    ? tr("apply.runtimeSummary", {
        runtime: plan.runtimeName || "node",
        path: contractHomePath(plan.runtimePath, homeDir),
      })
    : null;
  const selectedTargets = Array.isArray(transaction.selectedTargets)
    ? [...transaction.selectedTargets]
    : [];
  const selectedSet = new Set(selectedTargets);
  const inspectionsMap = inspections && typeof inspections === "object" ? inspections : {};
  const targetPickerItems = (Array.isArray(descriptors) ? descriptors : []).map((desc) => {
    const state = inspectionsMap[desc.id]?.adoptionState || "default";
    return {
      id: desc.id,
      label: desc.label || desc.id,
      selected: selectedSet.has(desc.id),
      adoptionState: state,
      adoptionStateLabel: adoptionStateLabel(tr, state),
      adoptionStateTone: adoptionStateTone(state),
    };
  });
  const files = (Array.isArray(plan.files) ? plan.files : []).map((f) => {
    const action = String(f.action || "write");
    return {
      ...f,
      action,
      actionLabel: formatFileActionLabel(action, tr),
      actionTone: resolveFileActionTone(action),
      displayPath: contractHomePath(f.path, homeDir),
    };
  });

  return {
    mode,
    ...base,
    emptyFilesMessage: tr("apply.files.empty"),
    diffHeaderPath,
    runtimeSummary,
    runtimePath: plan.runtimePath || null,
    canConfirm: Boolean(plan.canConfirm),
    busy: Boolean(transaction.busy),
    casConflict: Boolean(transaction.casConflict),
    warnings: Array.isArray(plan.warnings) ? [...plan.warnings] : [],
    errors: [
      ...(Array.isArray(plan.errors) ? plan.errors : []),
      ...(transaction.error ? [transaction.error] : []),
    ],
    files,
    diffLines: Array.isArray(plan.diffLines) ? plan.diffLines : [],
    outcomes: Array.isArray(transaction.outcomes) ? transaction.outcomes : null,
    selectedTargets,
    targetPickerItems,
  };
}

export function createApplyTransaction({
  mode = "apply",
  targetId = null,
  snapshot = null,
  selectedTargets = null,
  plan,
} = {}) {
  return {
    mode: APPLY_TRANSACTION_MODES.includes(mode) ? mode : "apply",
    targetId,
    ...(snapshot ? { snapshot } : {}),
    ...(selectedTargets !== null && selectedTargets !== undefined ? { selectedTargets } : {}),
    plan,
    busy: false,
    error: null,
    casConflict: false,
    outcomes: null,
  };
}

export function updateApplyTransaction(transaction, patch = {}) {
  if (!transaction) return null;
  return { ...transaction, ...patch };
}

async function planMultiTargetApply({
  ports,
  spec,
  selectedTargets,
  mode = "apply",
  snapshot = null,
  getAdapter,
}) {
  const orderedTargets = TARGET_IDS.filter((id) => (selectedTargets || []).includes(id));

  if (mode === "apply" && orderedTargets.length === 1) {
    const adapter = getAdapter(orderedTargets[0]);
    const singlePlan = await adapter.planApply(ports, spec);
    return {
      ...singlePlan,
      mode: "apply",
      targetPlans: [singlePlan],
    };
  }

  const targetPlans = [];
  const warnings = [];
  const errors = [];
  const files = [];
  const seenSharedFiles = new Set();
  const diffLines = [];
  let runtimePath = null;
  let runtimeName = null;

  if (orderedTargets.length === 0) {
    errors.push(
      mode === "snapshot-apply"
        ? msg("apply.error.selectTargetSnapshot")
        : msg("apply.error.selectTarget")
    );
  }

  for (const targetId of orderedTargets) {
    const adapter = getAdapter(targetId);
    if (!adapter) continue;
    const plan = await adapter.planApply(ports, spec);
    targetPlans.push(plan);
    if (!runtimePath && plan.runtimePath) {
      runtimePath = plan.runtimePath;
      runtimeName = plan.runtimeName;
    }
    for (const w of plan.warnings || []) warnings.push(msg("common.targetPrefixed", { target: plan.targetLabel, text: w }));
    for (const e of plan.errors || []) errors.push(msg("common.targetPrefixed", { target: plan.targetLabel, text: e }));
    for (const f of plan.files || []) {
      if (f.role === "target-config") {
        files.push({ ...f, target: targetId, targetLabel: plan.targetLabel });
      } else if (mode === "apply" && !seenSharedFiles.has(f.path)) {
        seenSharedFiles.add(f.path);
        files.push({ ...f });
      }
    }
    diffLines.push({ kind: "meta", text: `=== ${plan.targetLabel} (${plan.configPath}) ===` });
    diffLines.push(...(plan.diffLines || []));
  }

  return {
    mode,
    snapshot,
    target: orderedTargets.length === 1 ? orderedTargets[0] : null,
    targetLabel:
      mode === "snapshot-apply" && snapshot
        ? `Snapshot "${snapshot.name}"`
        : `${orderedTargets.length} Target${orderedTargets.length === 1 ? "" : "s"}`,
    configPath: `${orderedTargets.length} target(s)`,
    summaryCount: orderedTargets.length,
    runtimePath,
    runtimeName,
    canConfirm: errors.length === 0 && targetPlans.length > 0 && targetPlans.every((p) => p.canConfirm),
    targetPlans,
    warnings,
    errors,
    files,
    diffLines: diffLines.length ? diffLines : [{ kind: "meta", text: "(select a Target to preview diff)" }],
  };
}

function resolveBackupStore(backupStore, storagePorts, ports, hostSlug) {
  if (backupStore) return backupStore;
  return createBackupStore(storagePorts || ports, { hostSlug });
}

function normalizeSelectedTargets(selectedTargets, targetId) {
  const raw = Array.isArray(selectedTargets) ? selectedTargets : targetId ? [targetId] : [];
  return TARGET_IDS.filter((id) => raw.includes(id));
}

async function planUndoTransaction({ ports, backupStore, targetId, adapter }) {
  const latest = await backupStore.getLatestPreApplyBackup(targetId);
  return planRestoreFromBackup(ports, adapter, latest, { mode: "undo" });
}

async function planRestoreOriginalTransaction({ ports, backupStore, targetId, adapter }) {
  const original = await backupStore.readOriginalBackup(targetId);
  return planRestoreFromBackup(ports, adapter, original, { mode: "restore-original" });
}

async function planResetTransaction({ ports, backupStore, targetId, adapter }) {
  if (!adapter || typeof adapter.planReset !== "function") {
    throw new Error(`Reset is not supported for target "${targetId}".`);
  }
  const planOptions = adapter.requiresOriginalBackupForReset
    ? {
        requireOriginalBackup: true,
        hasOriginalBackup: Boolean(await backupStore.readOriginalBackup(targetId)),
      }
    : undefined;
  const rawPlan = await adapter.planReset(ports, planOptions);
  const targetLabel = rawPlan.targetLabel || adapter.fullName || adapter.label || targetId;
  const errors = [...(rawPlan.errors || [])];
  if (!rawPlan.canConfirm && errors.length === 0) {
    errors.push(msg("apply.error.nothingToReset", { target: targetLabel }));
  }
  return {
    ...rawPlan,
    mode: "reset",
    targetLabel,
    warnings: rawPlan.warnings || [],
    errors,
    files: rawPlan.canConfirm
      ? [
          {
            role: "target-config",
            path: rawPlan.configPath,
            action: adapter.resetAction || "reset",
          },
        ]
      : [],
  };
}

async function planRestoreAllTransaction({ ports, backupStore, adapters }) {
  return backupStore.planRestoreAllOriginals(ports, adapters);
}

const MODE_PLANNERS = Object.freeze({
  async apply({ ports, spec, targetId, selectedTargets, getAdapter }) {
    const ordered = normalizeSelectedTargets(selectedTargets, targetId);
    const plan = await planMultiTargetApply({
      ports,
      spec,
      selectedTargets: ordered,
      mode: "apply",
      getAdapter,
    });
    return {
      mode: "apply",
      targetId: ordered.length === 1 ? ordered[0] : null,
      selectedTargets: ordered,
      plan,
    };
  },

  async "snapshot-apply"({ ports, spec, targetId, selectedTargets, snapshot, getAdapter }) {
    const ordered = normalizeSelectedTargets(selectedTargets, targetId);
    const plan = await planMultiTargetApply({
      ports,
      spec,
      selectedTargets: ordered,
      mode: "snapshot-apply",
      snapshot,
      getAdapter,
    });
    return {
      mode: "snapshot-apply",
      targetId: null,
      snapshot,
      selectedTargets: ordered,
      plan,
    };
  },

  async undo({ ports, backupStore, targetId, getAdapter }) {
    const adapter = getAdapter(targetId);
    if (!adapter) throw new Error(`No adapter registered for target "${targetId}".`);
    const plan = await planUndoTransaction({ ports, backupStore, targetId, adapter });
    return { mode: "undo", targetId, plan };
  },

  async "restore-original"({ ports, backupStore, targetId, getAdapter }) {
    const adapter = getAdapter(targetId);
    if (!adapter) throw new Error(`No adapter registered for target "${targetId}".`);
    const plan = await planRestoreOriginalTransaction({ ports, backupStore, targetId, adapter });
    return { mode: "restore-original", targetId, plan };
  },

  async reset({ ports, backupStore, targetId, getAdapter }) {
    const adapter = getAdapter(targetId);
    const plan = await planResetTransaction({ ports, backupStore, targetId, adapter });
    return { mode: "reset", targetId, plan };
  },

  async "restore-all"({ ports, backupStore, listAdapters }) {
    const plan = await planRestoreAllTransaction({
      ports,
      backupStore,
      adapters: typeof listAdapters === "function" ? listAdapters() : [],
    });
    return { mode: "restore-all", targetId: null, plan };
  },
});

export async function planApplyTransaction({
  mode = "apply",
  ports,
  backupStore = null,
  storagePorts = null,
  hostSlug = null,
  spec = null,
  targetId = null,
  selectedTargets = null,
  snapshot = null,
  getAdapter,
  listAdapters,
} = {}) {
  const resolvedMode = APPLY_TRANSACTION_MODES.includes(mode) ? mode : "apply";
  const planner = MODE_PLANNERS[resolvedMode];
  const store = resolveBackupStore(backupStore, storagePorts, ports, hostSlug);
  const planned = await planner({
    ports,
    backupStore: store,
    spec,
    targetId,
    selectedTargets,
    snapshot,
    getAdapter,
    listAdapters,
  });
  return createApplyTransaction(planned);
}

export async function refreshApplyTransaction({
  transaction,
  ports,
  backupStore = null,
  storagePorts = null,
  hostSlug = null,
  spec = null,
  selectedTargets = undefined,
  getAdapter,
  listAdapters,
} = {}) {
  if (!transaction) return null;
  const resolvedMode = APPLY_TRANSACTION_MODES.includes(transaction.mode) ? transaction.mode : "apply";
  const planner = MODE_PLANNERS[resolvedMode];
  const store = resolveBackupStore(backupStore, storagePorts, ports, hostSlug);
  const nextSelectedTargets =
    selectedTargets !== undefined ? selectedTargets : transaction.selectedTargets;
  const planned = await planner({
    ports,
    backupStore: store,
    spec,
    targetId: transaction.targetId,
    selectedTargets: nextSelectedTargets,
    snapshot: transaction.snapshot || null,
    getAdapter,
    listAdapters,
  });
  return updateApplyTransaction(transaction, {
    targetId: planned.targetId,
    ...(planned.selectedTargets !== undefined ? { selectedTargets: planned.selectedTargets } : {}),
    plan: planned.plan,
    busy: false,
    error: null,
    casConflict: false,
    outcomes: null,
  });
}

async function executeSingleRestore({ transaction, ports, getAdapter, isCancelled }) {
  const { mode, targetId, plan } = transaction;
  const adapter = getAdapter(targetId);
  const result = await executeRestorePlan(ports, adapter, plan);
  if (isCancelled()) {
    return { ok: false, cancelled: true, error: msg("error.hostChanged") };
  }
  const isUndo = mode === "undo";
  return {
    ok: true,
    result,
    updatedInspections: { [targetId]: result.inspection },
    notice: {
      level: "success",
      text: isUndo
        ? msg("apply.notice.undone", { target: plan.targetLabel, path: plan.configPath })
        : msg("apply.notice.restoredOriginal", { target: plan.targetLabel, path: plan.configPath }),
    },
    toastBody: isUndo
      ? msg("apply.toast.undone", { target: plan.targetLabel })
      : msg("apply.toast.restoredOriginal", { target: plan.targetLabel }),
  };
}

async function executeReset({ transaction, ports, getAdapter, isCancelled }) {
  const { targetId, plan } = transaction;
  const adapter = getAdapter(targetId);
  const result = await adapter.reset(ports, plan);
  if (isCancelled()) {
    return { ok: false, cancelled: true, error: msg("error.hostChanged") };
  }
  return {
    ok: true,
    result,
    updatedInspections: { [targetId]: result.inspection },
    notice: {
      level: "success",
      text: msg("apply.notice.reset", { target: plan.targetLabel, path: plan.configPath }),
    },
    toastBody: msg("apply.toast.reset", { target: plan.targetLabel }),
  };
}

async function executeRestoreAll({ transaction, ports, listAdapters, isCancelled }) {
  const { plan } = transaction;
  const report = await executeRestoreAllOriginals(ports, listAdapters(), plan);
  if (isCancelled()) {
    return { ok: false, cancelled: true, error: msg("error.hostChanged") };
  }
  const updatedInspections = {};
  for (const outcome of report.outcomes) {
    if (outcome.inspection) {
      updatedInspections[outcome.target] = outcome.inspection;
    }
  }
  if (report.ok) {
    return {
      ok: true,
      report,
      lastRestoreReport: report,
      updatedInspections,
      notice: {
        level: "success",
        text: msg("apply.notice.restoredAll", { count: report.succeededCount }),
      },
      toastBody: msg("apply.toast.restoredAll"),
    };
  }
  const failedSummary = report.outcomes
    .filter((o) => !o.ok)
    .map((o) => msg("common.labeled", { label: o.targetLabel, text: o.error }));
  const hasCas = report.outcomes.some((o) => o.casConflict);
  const errMsg = msg("apply.error.restorePartial", {
    done: report.succeededCount,
    total: report.outcomes.length,
    failed: failedSummary,
  });
  return {
    ok: false,
    casConflict: hasCas,
    partialFailure: report.partialFailure,
    report,
    lastRestoreReport: report,
    outcomes: report.outcomes,
    updatedInspections,
    error: errMsg,
    notice: { level: "warning", text: errMsg },
  };
}

async function executeMultiTargetApply({
  transaction,
  ports,
  spec,
  getAdapter,
  makeBeforeWriteHook,
  isCancelled,
}) {
  const { mode, plan, snapshot } = transaction;
  const isSnap = mode === "snapshot-apply";
  const reason = isSnap ? "snapshot-apply" : "apply";
  const outcomes = [];
  const updatedInspections = {};
  let lastSavedSpec = null;

  for (const tPlan of plan.targetPlans) {
    if (isCancelled()) {
      return { ok: false, cancelled: true, error: msg("error.hostChanged") };
    }
    const adapter = getAdapter(tPlan.target);
    try {
      const res = await adapter.apply(ports, spec, tPlan, {
        beforeWriteHook: makeBeforeWriteHook(reason, ports),
      });
      if (isCancelled()) {
        return { ok: false, cancelled: true, error: msg("error.hostChanged") };
      }
      lastSavedSpec = res.specSaved;
      updatedInspections[tPlan.target] = res.inspection;
      outcomes.push({
        target: tPlan.target,
        targetLabel: tPlan.targetLabel,
        configPath: tPlan.configPath,
        ok: true,
        casConflict: false,
        error: null,
      });
    } catch (err) {
      if (isCancelled()) {
        return { ok: false, cancelled: true, error: msg("error.hostChanged") };
      }
      const casConflict = err?.code === "CAS_CONFLICT";
      outcomes.push({
        target: tPlan.target,
        targetLabel: tPlan.targetLabel,
        configPath: tPlan.configPath,
        ok: false,
        casConflict,
        error: casConflict
          ? msg("apply.error.casConflictPath", { path: tPlan.configPath })
          : (err?.message || String(err)),
      });
    }
  }

  if (isCancelled()) {
    return { ok: false, cancelled: true, error: msg("error.hostChanged") };
  }

  const failed = outcomes.filter((o) => !o.ok);
  if (failed.length === 0) {
    const snapName = snapshot?.name || "Snapshot";
    const appliedLabel = outcomes[0]?.targetLabel || plan.targetLabel;
    return {
      ok: true,
      outcomes,
      savedSpec: lastSavedSpec,
      updatedInspections,
      notice: {
        level: "success",
        text: isSnap
          ? msg("apply.notice.snapshotApplied", { name: snapName, count: outcomes.length })
          : msg("apply.notice.appliedCount", { count: outcomes.length }),
      },
      toastBody: isSnap
        ? msg("apply.toast.snapshotApplied", { name: snapName })
        : outcomes.length > 1
          ? msg("apply.toast.appliedCount", { count: outcomes.length })
          : appliedLabel
            ? msg("apply.toast.applied", { target: appliedLabel })
            : msg("apply.toast.appliedTarget"),
    };
  }

  const hasCas = failed.some((o) => o.casConflict);
  const failedSummary = failed.map((o) => msg("common.labeled", { label: o.targetLabel, text: o.error }));
  const errMsg = msg("apply.error.applyPartial", {
    done: outcomes.length - failed.length,
    total: outcomes.length,
    failed: failedSummary,
  });
  return {
    ok: false,
    casConflict: hasCas,
    outcomes,
    savedSpec: lastSavedSpec,
    updatedInspections,
    error: errMsg,
    notice: { level: "warning", text: errMsg },
  };
}

async function executeSingleTargetApply({
  transaction,
  ports,
  spec,
  getAdapter,
  makeBeforeWriteHook,
  isCancelled,
}) {
  const { targetId, plan } = transaction;
  const singleTargetId = targetId || plan.target || plan.targetPlans?.[0]?.target;
  const singlePlan = plan.targetPlans?.[0] || plan;
  const adapter = getAdapter(singleTargetId);
  const result = await adapter.apply(ports, spec, singlePlan, {
    beforeWriteHook: makeBeforeWriteHook("apply", ports),
  });
  if (isCancelled()) {
    return { ok: false, cancelled: true, error: msg("error.hostChanged") };
  }
  return {
    ok: true,
    result,
    savedSpec: result.specSaved,
    updatedInspections: { [singleTargetId]: result.inspection },
    notice: {
      level: "success",
      text: msg("apply.notice.applied", { target: singlePlan.targetLabel, path: singlePlan.configPath }),
    },
    toastBody: msg("apply.toast.applied", { target: singlePlan.targetLabel }),
  };
}

const MODE_EXECUTORS = Object.freeze({
  undo: executeSingleRestore,
  "restore-original": executeSingleRestore,
  reset: executeReset,
  "restore-all": executeRestoreAll,
  "snapshot-apply": executeMultiTargetApply,
  apply(ctx) {
    const targetPlans = ctx.transaction.plan?.targetPlans;
    if (Array.isArray(targetPlans) && targetPlans.length > 1) {
      return executeMultiTargetApply(ctx);
    }
    return executeSingleTargetApply(ctx);
  },
});

export async function executeApplyTransaction({
  transaction,
  ports,
  backupStore = null,
  spec,
  getAdapter,
  listAdapters,
  beforeWriteHook = null,
  isCancelled = () => false,
}) {
  if (!transaction || !transaction.plan) {
    return { ok: false, error: msg("error.noApplyPlan") };
  }
  if (!transaction.plan.canConfirm) {
    return {
      ok: false,
      error: transaction.plan.errors?.length
        ? msg("common.list", { items: transaction.plan.errors })
        : msg("error.planBlocked"),
    };
  }
  const mode = APPLY_TRANSACTION_MODES.includes(transaction.mode) ? transaction.mode : "apply";
  const executor = MODE_EXECUTORS[mode] || MODE_EXECUTORS.apply;
  const resolvedBeforeWriteHookFactory = (reason, targetPorts) => async (info) => {
    if (backupStore) {
      await backupStore.captureBackupsBeforeWrite(targetPorts, { ...info, reason });
    }
    if (typeof beforeWriteHook === "function") {
      await beforeWriteHook(info);
    }
  };

  try {
    return await executor({
      transaction,
      ports,
      spec,
      getAdapter,
      listAdapters,
      makeBeforeWriteHook: resolvedBeforeWriteHookFactory,
      isCancelled,
    });
  } catch (err) {
    const casConflict = err?.code === "CAS_CONFLICT";
    const message = casConflict ? CAS_CONFLICT_MESSAGE : (err?.message || String(err));
    if (isCancelled()) {
      return { ok: false, cancelled: true, casConflict, error: message };
    }
    return { ok: false, casConflict, error: message };
  }
}
