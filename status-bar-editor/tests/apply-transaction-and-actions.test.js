import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import {
  APPLY_TRANSACTION_MODES,
  createApplyTransaction,
  describeApplyTransaction,
  executeApplyTransaction,
  planApplyTransaction,
  refreshApplyTransaction,
  updateApplyTransaction,
} from "../mods/status-bar-editor/core/apply-transaction.js";
import { createBackupStore } from "../mods/status-bar-editor/core/backups.js";
import { getAdapter, listAdapters } from "../mods/status-bar-editor/core/adapters/index.js";
import { createDefaultSpec } from "../mods/status-bar-editor/core/schema.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { createTranslator } from "../mods/status-bar-editor/core/i18n.js";

const en = createTranslator("en").msg;

test("describeApplyTransaction invariant: all 6 Apply transaction modes yield complete declarative modal view-models", () => {
  const homeDir = "/Users/dev";
  const samplesByMode = {
    apply: createApplyTransaction({
      mode: "apply",
      targetId: "claude",
      selectedTargets: ["claude"],
      plan: {
        target: "claude",
        targetLabel: "Claude Code",
        configPath: "/Users/dev/.claude/settings.json",
        runtimePath: "/Users/dev/.nvm/versions/node/v22/bin/node",
        runtimeName: "node",
        inspection: { adoptionState: "external" },
        canConfirm: true,
        warnings: ["Existing external command"],
        errors: [],
        files: [{ role: "target-config", path: "/Users/dev/.claude/settings.json", action: "patch" }],
        diffLines: [{ kind: "add", text: '"statusLine": {}' }],
      },
    }),
    "snapshot-apply": createApplyTransaction({
      mode: "snapshot-apply",
      snapshot: { id: "snap-1", name: "Daily Minimal" },
      selectedTargets: ["claude", "pi"],
      plan: {
        targetLabel: 'Snapshot "Daily Minimal"',
        configPath: "2 target(s)",
        canConfirm: true,
        warnings: [],
        errors: [],
        files: [],
        diffLines: [],
      },
    }),
    undo: createApplyTransaction({
      mode: "undo",
      targetId: "claude",
      plan: {
        targetLabel: "Claude Code",
        configPath: "/Users/dev/.claude/settings.json",
        canConfirm: true,
        warnings: [],
        errors: [],
        files: [{ role: "target-config", path: "/Users/dev/.claude/settings.json", action: "restore" }],
        diffLines: [],
      },
    }),
    "restore-original": createApplyTransaction({
      mode: "restore-original",
      targetId: "pi",
      plan: {
        targetLabel: "Pi Coding Agent",
        configPath: "/Users/dev/.pi/agent/extensions/herdr-status-bar.js",
        backup: { existed: false },
        canConfirm: true,
        warnings: [],
        errors: [],
        files: [{ role: "target-config", path: "/Users/dev/.pi/agent/extensions/herdr-status-bar.js", action: "delete" }],
        diffLines: [],
      },
    }),
    reset: createApplyTransaction({
      mode: "reset",
      targetId: "codex",
      plan: {
        targetLabel: "Codex CLI",
        configPath: "/Users/dev/.codex/config.toml",
        canConfirm: true,
        warnings: [],
        errors: [],
        files: [{ role: "target-config", path: "/Users/dev/.codex/config.toml", action: "reset" }],
        diffLines: [],
      },
    }),
    "restore-all": createApplyTransaction({
      mode: "restore-all",
      plan: {
        actionablePlans: [{ target: "claude" }, { target: "pi" }],
        skippedTargets: [{ targetLabel: "Codex CLI", reason: "no backup" }],
        configPath: "2 target(s)",
        canConfirm: true,
        warnings: [],
        errors: [],
        files: [],
        diffLines: [],
      },
    }),
  };

  for (const mode of APPLY_TRANSACTION_MODES) {
    const tx = samplesByMode[mode];
    assert.ok(tx, `sample transaction defined for ${mode}`);
    assert.equal(Object.prototype.hasOwnProperty.call(tx, "viewModel"), false, `createApplyTransaction(${mode}) must not eagerly build viewModel`);
    const updated = updateApplyTransaction(tx, { busy: true });
    assert.equal(Object.prototype.hasOwnProperty.call(updated, "viewModel"), false, `updateApplyTransaction(${mode}) must not eagerly build viewModel`);
    const vm = describeApplyTransaction(tx, { homeDir });
    assert.equal(vm.mode, mode);
    assert.ok(vm.title.length > 0);
    assert.ok(vm.subtitle.length > 0);
    assert.ok(vm.badge.length > 0);
    assert.ok(vm.filesHeader.length > 0);
    assert.ok(vm.confirmLabel.length > 0);
    assert.ok(vm.busyLabel.length > 0);
    assert.equal(vm.showTargetPicker, mode === "apply" || mode === "snapshot-apply");
    assert.equal(vm.confirmTone, mode === "reset" ? "danger" : "primary");
  }

  const claudeVm = describeApplyTransaction(samplesByMode.apply, { homeDir });
  assert.equal(claudeVm.diffHeaderPath, "~/.claude/settings.json");
  assert.equal(claudeVm.runtimeSummary, "Runtime (node): ~/.nvm/versions/node/v22/bin/node");
  assert.equal(claudeVm.badge, "external");

  // On-demand localization with a non-English translator produces localized labels directly
  const jaTr = createTranslator("ja");
  const claudeJaVm = describeApplyTransaction(samplesByMode.apply, { homeDir, tr: jaTr });
  assert.equal(claudeJaVm.confirmLabel, jaTr("apply.confirm"));
  assert.notEqual(claudeJaVm.confirmLabel, claudeVm.confirmLabel);
  assert.equal(claudeJaVm.badge, jaTr("adoption.state.external"));

  const restoreOrigVm = describeApplyTransaction(samplesByMode["restore-original"], { homeDir });
  assert.equal(restoreOrigVm.badge, "remove file");

  const restoreAllVm = describeApplyTransaction(samplesByMode["restore-all"], { homeDir });
  assert.equal(restoreAllVm.confirmLabel, "Restore 2 Targets");
  assert.match(restoreAllVm.skippedSummary, /Codex CLI \(no backup\)/);
});

test("Apply transaction lifecycle executes all 6 modes end-to-end with toastBody, CAS conflict recovery, and cancellation safety", async (t) => {
  const ports = await createTempHostPorts(t);
  const claudeCfg = path.join(ports.home(), ".claude", "settings.json");
  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  await fs.writeFile(
    claudeCfg,
    `${JSON.stringify({ statusLine: { type: "command", command: "~/.claude/orig.sh" } }, null, 2)}\n`,
    "utf8"
  );

  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  // 1) Multi-target Apply (claude + pi)
  const applyModal = await ctrl.openApplyModal(["claude", "pi"]);
  assert.equal(applyModal.viewModel, undefined);
  const applyVm = ctrl.getApplyModalDescriptor();
  assert.equal(applyVm.showTargetPicker, true);
  assert.equal(applyVm.confirmLabel, "Apply to 2 Targets");
  const zhTr = createTranslator("zh-CN");
  assert.equal(ctrl.getApplyModalDescriptor({ tr: zhTr }).confirmLabel, zhTr.count("apply.confirmCount", 2));
  const applyRes = await ctrl.confirmApply();
  assert.equal(applyRes.ok, true, applyRes.error);
  assert.equal(en(applyRes.toastBody), "Applied configuration to 2 Targets.");

  // 2) Save snapshot -> modify native Claude padding -> Snapshot Apply (so Pre-Apply Backup differs)
  const snap = await ctrl.saveNamedSnapshot({ name: "Baseline" });
  ctrl.updateTargetNative("claude", { padding: 3 });
  await ctrl.openApplyModal("claude");
  assert.equal((await ctrl.confirmApply()).ok, true);

  const snapModal = await ctrl.openRestoreAndApplySnapshot(snap.id, ["claude"]);
  assert.equal(snapModal.viewModel, undefined);
  const snapVm = ctrl.getApplyModalDescriptor();
  assert.equal(snapVm.mode, "snapshot-apply");
  assert.match(snapVm.title, /Baseline/);
  const snapRes = await ctrl.confirmApply();
  assert.equal(snapRes.ok, true, snapRes.error);
  assert.match(en(snapRes.toastBody), /Restored and applied/);

  // 3) Undo Last Apply (with CAS conflict check first, then refresh + succeed)
  const undoModal = await ctrl.openUndoLastApplyModal("claude");
  assert.equal(undoModal.plan.canConfirm, true);
  assert.equal(ctrl.getApplyModalDescriptor().confirmLabel, "Confirm Undo");
  const currentText = await fs.readFile(claudeCfg, "utf8");
  await fs.writeFile(
    claudeCfg,
    `${JSON.stringify({ ...JSON.parse(currentText), externalEdit: true }, null, 2)}\n`,
    "utf8"
  );
  const casUndo = await ctrl.confirmApply();
  assert.equal(casUndo.ok, false);
  assert.equal(casUndo.casConflict, true);
  assert.equal(ctrl.applyModal.busy, false);
  assert.equal(ctrl.applyModal.viewModel, undefined);
  assert.equal(ctrl.getApplyModalDescriptor().casConflict, true);

  await ctrl.refreshApplyModal();
  const undoRes = await ctrl.confirmApply();
  assert.equal(undoRes.ok, true, undoRes.error);
  assert.equal(en(undoRes.toastBody), "Undid last Apply for Claude Code.");

  // 4) Reset Target (pi -> delete action from adapter.resetAction)
  const resetModal = await ctrl.openResetTargetModal("pi");
  const resetVm = ctrl.getApplyModalDescriptor();
  assert.equal(resetVm.mode, "reset");
  assert.equal(resetVm.confirmTone, "danger");
  assert.equal(resetModal.plan.files[0].action, "delete");
  const resetRes = await ctrl.confirmApply();
  assert.equal(resetRes.ok, true, resetRes.error);
  assert.equal(en(resetRes.toastBody), "Reset Pi Coding Agent to default.");

  // 5) Restore Original (claude -> returns ~/.claude/orig.sh)
  const origModal = await ctrl.openRestoreOriginalModal("claude");
  assert.equal(origModal.viewModel, undefined);
  assert.equal(ctrl.getApplyModalDescriptor().confirmLabel, "Confirm Restore");
  const origRes = await ctrl.confirmApply();
  assert.equal(origRes.ok, true, origRes.error);
  assert.equal(en(origRes.toastBody), "Restored Original Backup for Claude Code.");
  assert.equal(ctrl.inspections.claude.externalCommand, "~/.claude/orig.sh");

  // 6) Re-apply then Restore All Originals
  await ctrl.openApplyModal(["claude", "pi"]);
  assert.equal((await ctrl.confirmApply()).ok, true);
  const restoreAllModal = await ctrl.openRestoreAllOriginalsModal();
  assert.equal(restoreAllModal.viewModel, undefined);
  assert.equal(ctrl.getApplyModalDescriptor().mode, "restore-all");
  const restoreAllRes = await ctrl.confirmApply();
  assert.equal(restoreAllRes.ok, true, restoreAllRes.error);
  assert.equal(en(restoreAllRes.toastBody), "Restored Original Backups across backed-up Targets.");

  // Direct executeApplyTransaction cancellation guard
  const cancelled = await executeApplyTransaction({
    transaction: createApplyTransaction({
      mode: "apply",
      targetId: "claude",
      plan: { target: "claude", targetLabel: "Claude Code", canConfirm: true, targetPlans: [{ target: "claude" }] },
    }),
    ports,
    spec: ctrl.spec,
    getAdapter: () => ({
      apply: async () => ({ specSaved: ctrl.spec, inspection: ctrl.inspections.claude }),
    }),
    listAdapters: () => [],
    beforeWriteHook: async () => {},
    isCancelled: () => true,
  });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);
});

test("planApplyTransaction and refreshApplyTransaction dispatch all 6 modes through backupStore and recover from CAS conflicts", async (t) => {
  const storagePorts = await createTempHostPorts(t, { nowStart: 1710020000000 });
  const targetPorts = await createTempHostPorts(t, { nowStart: 1710020100000 });
  const backupStore = createBackupStore(storagePorts, { hostSlug: "box-alpha" });
  const otherHostStore = backupStore.forHost("box-beta");

  const claudeCfg = path.join(targetPorts.home(), ".claude", "settings.json");
  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  await fs.writeFile(
    claudeCfg,
    `${JSON.stringify({ statusLine: { type: "command", command: "~/.claude/box-alpha-orig.sh" } }, null, 2)}\n`,
    "utf8"
  );

  const spec = createDefaultSpec();
  const hookTargets = [];
  const common = {
    ports: targetPorts,
    backupStore,
    spec,
    getAdapter,
    listAdapters,
  };

  // Helper: induce external edit on claudeCfg, verify CAS failure, refresh via unified refreshApplyTransaction, then succeed
  async function assertCasConflictAndUnifiedRefresh(tx, specOverride = spec) {
    const cur = JSON.parse(await fs.readFile(claudeCfg, "utf8"));
    await fs.writeFile(
      claudeCfg,
      `${JSON.stringify({ ...cur, externalTick: (cur.externalTick || 0) + 1 }, null, 2)}\n`,
      "utf8"
    );
    const casRes = await executeApplyTransaction({
      ...common,
      spec: specOverride,
      transaction: tx,
      beforeWriteHook: (info) => hookTargets.push(info.target),
    });
    assert.equal(casRes.ok, false, `${tx.mode}: expected CAS conflict before refresh`);
    assert.equal(casRes.casConflict, true, `${tx.mode}: expected casConflict flag`);

    const failedTx = updateApplyTransaction(tx, {
      busy: false,
      casConflict: true,
      error: casRes.error,
      outcomes: casRes.outcomes ?? null,
    });
    const refreshed = await refreshApplyTransaction({
      ...common,
      spec: specOverride,
      transaction: failedTx,
    });
    assert.equal(refreshed.mode, tx.mode);
    assert.equal(refreshed.casConflict, false);
    assert.equal(refreshed.error, null);
    assert.equal(refreshed.outcomes, null);
    assert.equal(refreshed.busy, false);
    assert.equal(refreshed.plan.canConfirm, true, `${tx.mode}: refreshed plan must be confirmable`);

    const okRes = await executeApplyTransaction({
      ...common,
      spec: specOverride,
      transaction: refreshed,
      beforeWriteHook: (info) => hookTargets.push(info.target),
    });
    assert.equal(okRes.ok, true, `${tx.mode}: expected success after refresh: ${okRes.error}`);
    return okRes;
  }

  // 1) mode: "apply" (including target selection update via refreshApplyTransaction)
  const applyTx = await planApplyTransaction({ ...common, mode: "apply", selectedTargets: ["claude"] });
  assert.equal(applyTx.mode, "apply");
  assert.equal(applyTx.targetId, "claude");
  const expandedApplyTx = await refreshApplyTransaction({
    ...common,
    transaction: applyTx,
    selectedTargets: ["claude", "pi"],
  });
  assert.deepEqual(expandedApplyTx.selectedTargets, ["claude", "pi"]);
  assert.equal(expandedApplyTx.targetId, null);
  await assertCasConflictAndUnifiedRefresh(applyTx);
  assert.equal(hookTargets.includes("claude"), true);
  // Backups written strictly to box-alpha, never box-beta
  assert.ok(await backupStore.readOriginalBackup("claude"));
  assert.equal(await otherHostStore.readOriginalBackup("claude"), null);

  // 2) mode: "snapshot-apply"
  const savedSnap = await backupStore.saveSnapshot({ name: "Alpha Snap", spec });
  const mutatedSpec = createDefaultSpec();
  mutatedSpec.targets.claude.native.padding = 4;
  const secondApply = await planApplyTransaction({ ...common, spec: mutatedSpec, mode: "apply", selectedTargets: ["claude"] });
  assert.equal((await executeApplyTransaction({ ...common, spec: mutatedSpec, transaction: secondApply })).ok, true);

  const snapTx = await planApplyTransaction({
    ...common,
    mode: "snapshot-apply",
    snapshot: savedSnap,
    selectedTargets: ["claude"],
  });
  assert.equal(snapTx.mode, "snapshot-apply");
  await assertCasConflictAndUnifiedRefresh(snapTx, savedSnap.spec);

  // 3) mode: "undo"
  const undoTx = await planApplyTransaction({ ...common, mode: "undo", targetId: "claude" });
  assert.equal(undoTx.mode, "undo");
  await assertCasConflictAndUnifiedRefresh(undoTx);
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine.padding, 4);

  // 4) mode: "reset"
  const resetTx = await planApplyTransaction({ ...common, mode: "reset", targetId: "claude" });
  assert.equal(resetTx.mode, "reset");
  await assertCasConflictAndUnifiedRefresh(resetTx);
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine, undefined);

  // 5) mode: "restore-original"
  const restoreOrigTx = await planApplyTransaction({ ...common, mode: "restore-original", targetId: "claude" });
  assert.equal(restoreOrigTx.mode, "restore-original");
  await assertCasConflictAndUnifiedRefresh(restoreOrigTx);
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine.command, "~/.claude/box-alpha-orig.sh");

  // 6) mode: "restore-all"
  const reapplyTx = await planApplyTransaction({ ...common, mode: "apply", selectedTargets: ["claude"] });
  assert.equal((await executeApplyTransaction({ ...common, transaction: reapplyTx })).ok, true);
  const restoreAllTx = await planApplyTransaction({ ...common, mode: "restore-all" });
  assert.equal(restoreAllTx.mode, "restore-all");
  await assertCasConflictAndUnifiedRefresh(restoreAllTx);
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine.command, "~/.claude/box-alpha-orig.sh");
});
