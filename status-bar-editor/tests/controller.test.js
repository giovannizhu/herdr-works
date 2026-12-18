import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import { getAdapter } from "../mods/status-bar-editor/core/adapters/index.js";
import * as controllerModule from "../mods/status-bar-editor/core/controller.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { mergeMachineList } from "../mods/status-bar-editor/core/machines.js";
import { buildTargetPreviewProjection } from "../mods/status-bar-editor/core/mocks.js";
import { rowPlainText, stripAnsi } from "../mods/status-bar-editor/core/renderer.js";
import { createTranslator } from "../mods/status-bar-editor/core/i18n.js";

const en = createTranslator("en").msg;

test("WorkbenchController hydrates safely without writing disk, inspects external Claude config, and composes draft without mutating settings.json", async (t) => {
  const ports = await createTempHostPorts(t);
  const claudeCfg = path.join(ports.home(), ".claude", "settings.json");
  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  const initialConfig = {
    permissions: { allow: ["Read"] },
    statusLine: { type: "command", command: "~/.claude/legacy.sh" },
  };
  await fs.writeFile(claudeCfg, `${JSON.stringify(initialConfig, null, 2)}\n`, "utf8");

  const ctrl = new WorkbenchController({ ports });
  assert.equal(ctrl.hydrated, false);
  // Pre-load safety: confirmApply must refuse before hydrate
  await assert.rejects(() => ctrl.confirmApply(), /hydrat/i);

  await ctrl.hydrate();
  assert.equal(ctrl.hydrated, true);
  assert.equal(ctrl.isDirty(), false);
  assert.equal(ctrl.inspections.claude.adoptionState, "external");
  assert.equal(ctrl.inspections.claude.externalCommand, "~/.claude/legacy.sh");

  // Load preset, add row, add/toggle/reorder/update segment — must NOT touch ~/.claude/settings.json
  ctrl.loadPreset("telemetry_dense");
  assert.equal(ctrl.isDirty(), true);
  assert.equal(ctrl.getActiveProfile().rows.length, 2);

  ctrl.addRow();
  assert.equal(ctrl.getActiveProfile().rows.length, 3);
  const addedSeg = ctrl.addSegment(2, "left", "text");
  assert.ok(addedSeg);
  ctrl.updateSegment(2, addedSeg.id, { prefix: "★ ", options: { text: "CUSTOM" }, color: "ansi3", bold: true });
  ctrl.addSegment(2, "left", "clock");
  const row2Left = ctrl.getActiveProfile().rows[2].left;
  assert.equal(row2Left.length, 2);

  // Move second segment left
  ctrl.moveSegment(2, "left", row2Left[1].id, -1);
  assert.equal(ctrl.getActiveProfile().rows[2].left[0].type, "clock");

  // Toggle disabled and swap to right
  ctrl.toggleSegment(2, "left", addedSeg.id);
  assert.equal(ctrl.getActiveProfile().rows[2].left.find((s) => s.id === addedSeg.id).enabled, false);
  ctrl.toggleSegment(2, "left", addedSeg.id);
  ctrl.swapSegmentSide(2, "left", addedSeg.id);
  assert.equal(ctrl.getActiveProfile().rows[2].right.some((s) => s.id === addedSeg.id), true);

  // Pointer drag-reorder helper moves segment across rows and groups cleanly
  const movedCrossRow = ctrl.moveSegmentToSlot(2, "right", addedSeg.id, 1, "left", 0);
  assert.equal(movedCrossRow, true);
  assert.equal(ctrl.getActiveProfile().rows[1].left[0].id, addedSeg.id);
  // Move back to row 2 right so row 2 preview check stays meaningful
  ctrl.moveSegmentToSlot(1, "left", addedSeg.id, 2, "right", null);
  assert.equal(ctrl.getActiveProfile().rows[2].right.some((s) => s.id === addedSeg.id), true);

  // Preview projection reflects draft
  ctrl.setPreviewScenario("worktree_pr");
  ctrl.setPreviewColumns(120);
  const preview = ctrl.getPreviewProjection();
  assert.equal(preview.rows.length, 3);
  assert.ok(rowPlainText(preview.rows[2]).includes("★ CUSTOM"));

  // Confirm ~/.claude/settings.json is STILL untouched before Apply
  const diskBeforeApply = JSON.parse(await fs.readFile(claudeCfg, "utf8"));
  assert.deepEqual(diskBeforeApply, initialConfig);
});

test("WorkbenchController end-to-end Apply modal, CAS conflict handling, Target override, and Run Real Test", async (t) => {
  const ports = await createTempHostPorts(t);
  const claudeCfg = path.join(ports.home(), ".claude", "settings.json");
  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  await fs.writeFile(
    claudeCfg,
    `${JSON.stringify({ permissions: { allow: ["Bash"] }, mcpServers: { s: { command: "echo" } } }, null, 2)}\n`,
    "utf8"
  );

  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();
  assert.equal(ctrl.inspections.claude.adoptionState, "default");

  // Switch to Claude tab, customize native options + per-target override
  ctrl.setActiveTab("claude");
  ctrl.setTargetInheritShared("claude", false);
  ctrl.updateTargetNative("claude", { padding: 1, refreshInterval: 3, hideVimModeIndicator: true });
  ctrl.updateProfileStyle({ separator: "dot", barStyle: "dots" });

  // Run Real Test BEFORE Apply must execute real Managed Runner against active draft without touching ~/.claude/settings.json
  ctrl.setPreviewScenario("context_critical");
  ctrl.setPreviewColumns(100);
  const preTest = await ctrl.runRealTest("claude");
  assert.equal(preTest.ok, true, preTest.error || preTest.stderr);
  assert.equal(preTest.exitCode, 0);
  assert.equal(typeof preTest.latencyMs, "number");
  assert.ok(preTest.latencyMs >= 0);
  assert.ok(stripAnsi(preTest.stdout).includes("92%"));

  // Confirm ~/.claude/settings.json STILL has no statusLine before Apply
  const stillClean = JSON.parse(await fs.readFile(claudeCfg, "utf8"));
  assert.equal(stillClean.statusLine, undefined);

  // Open Apply Modal -> simulate concurrent disk edit -> verify CAS conflict surfaces cleanly
  const modal = await ctrl.openApplyModal("claude");
  assert.equal(modal.plan.canConfirm, true);

  await fs.writeFile(
    claudeCfg,
    `${JSON.stringify({ permissions: { allow: ["Bash"] }, mcpServers: { s: { command: "echo" } }, concurrentFlag: 1 }, null, 2)}\n`,
    "utf8"
  );
  const casOutcome = await ctrl.confirmApply();
  assert.equal(casOutcome.ok, false);
  assert.equal(casOutcome.casConflict, true);
  assert.ok(ctrl.applyModal && ctrl.applyModal.error);

  // Refresh Apply Modal diff and confirm cleanly
  await ctrl.openApplyModal("claude");
  const okOutcome = await ctrl.confirmApply();
  assert.equal(okOutcome.ok, true);
  assert.equal(ctrl.applyModal, null);
  assert.equal(ctrl.isDirty(), false);
  assert.equal(ctrl.inspections.claude.adoptionState, "managed");

  const finalCfg = JSON.parse(await fs.readFile(claudeCfg, "utf8"));
  assert.equal(finalCfg.concurrentFlag, 1);
  assert.deepEqual(finalCfg.mcpServers, { s: { command: "echo" } });
  assert.equal(finalCfg.statusLine.padding, 1);
  assert.equal(finalCfg.statusLine.refreshInterval, 3);
  assert.equal(finalCfg.statusLine.hideVimModeIndicator, true);

  // Run Real Test AFTER Apply executes deployed Managed Runner cleanly
  const postTest = await ctrl.runRealTest("claude");
  assert.equal(postTest.ok, true, postTest.error || postTest.stderr);
  assert.equal(postTest.exitCode, 0);
  assert.ok(postTest.spans.length >= 1);

  // Fresh controller hydrating from disk restores the persisted spec verbatim
  const ctrl2 = new WorkbenchController({ ports });
  await ctrl2.hydrate();
  assert.equal(ctrl2.spec.targets.claude.inheritShared, false);
  assert.equal(ctrl2.spec.targets.claude.native.padding, 1);
  assert.equal(ctrl2.spec.targets.claude.override.separator, "dot");
  assert.equal(ctrl2.inspections.claude.adoptionState, "managed");
});

test("WorkbenchController surfaces missing-runtime failure clearly in Apply modal and Run Real Test", async (t) => {
  const ports = await createTempHostPorts(t, {
    execOverride: async () => ({ code: 1, stdout: "", stderr: "" }),
  });

  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  const modal = await ctrl.openApplyModal("claude");
  assert.equal(modal.plan.canConfirm, false);
  assert.ok(modal.plan.errors.some((e) => /node/i.test(en(e))));

  const testRes = await ctrl.runRealTest("claude");
  assert.equal(testRes.ok, false);
  assert.ok(/node/i.test(en(testRes.error)));
});

test("WorkbenchController exposes explicit hydration/drawer/machine seams, delegates native normalization, reset eligibility, and preview projection", async (t) => {
  const ports = await createTempHostPorts(t);
  let listCalls = 0;
  const discovered = mergeMachineList(
    [{ name: "devbox", label: "Dev Box", layout: "ready" }],
    [{ name: "devbox", target: "dev@10.0.0.2", state: "connected" }]
  );

  const ctrl = new WorkbenchController({
    ports,
    listMachines: async () => {
      listCalls += 1;
      return discovered;
    },
  });

  // Dead methods, redundant aliases, and unused constants removed cleanly
  assert.equal(ctrl.resetTarget, undefined);
  assert.equal(ctrl.reorderCodexItem, undefined);
  assert.equal(ctrl.realTest, undefined);
  assert.equal("realTest" in ctrl, false);
  assert.equal(ctrl.toggleSnapshotApplyTarget, undefined);
  assert.equal(ctrl.buildSnapshotApplyPlan, undefined);
  assert.equal(ctrl.buildMultiTargetApplyPlan, undefined);
  assert.equal(ctrl.makeBeforeWriteHook, undefined);
  assert.equal(controllerModule.PREVIEW_COLUMN_PRESETS, undefined);
  assert.equal(controllerModule.SPLIT_DIVIDER_STYLES, undefined);
  assert.equal(controllerModule.DEFAULT_SPLIT_DIVIDER_CHAR, undefined);
  assert.equal(ctrl.backupStore.hostSlug, null);

  // hydrateOnce deduplicates concurrent calls and updates machines without external field pokes
  const [r1, r2] = await Promise.all([ctrl.hydrateOnce(() => null), ctrl.hydrateOnce(() => null)]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(listCalls, 1);
  assert.equal(ctrl.isHydrating(), false);
  assert.equal(ctrl.machines.some((m) => m.id === "devbox"), true);

  // Explicit snapshots drawer and machines setters
  assert.equal(ctrl.snapshotsDrawerOpen, false);
  ctrl.setSnapshotsDrawerOpen(true);
  assert.equal(ctrl.snapshotsDrawerOpen, true);
  assert.equal(ctrl.toggleSnapshotsDrawer(), false);
  assert.equal(ctrl.snapshotsDrawerOpen, false);
  ctrl.setMachines([]);
  assert.equal(ctrl.machines.length, 1);

  // Native option normalization delegates to each Target adapter + TARGET_OPTION_CONSTRAINTS
  ctrl.updateTargetNative("claude", { padding: 99, refreshInterval: -5, hideVimModeIndicator: 1 });
  assert.deepEqual(ctrl.spec.targets.claude.native, {
    padding: 16,
    refreshInterval: 0,
    hideVimModeIndicator: true,
  });
  ctrl.updateTargetNative("antigravity", {
    padding: -3,
    stack_with_default: true,
    usageIndicators: ["quota", "bogus", "context", "quota"],
  });
  assert.deepEqual(ctrl.spec.targets.antigravity.native, {
    enabled: true,
    padding: 0,
    stackWithDefault: true,
    usageIndicators: ["quota", "context"],
  });
  ctrl.updateTargetNative("pi", { liveWatch: false });
  assert.deepEqual(ctrl.spec.targets.pi.native, {
    showExtensionStatuses: true,
    liveWatch: false,
  });

  // Invariant: getPreviewProjection matches buildTargetPreviewProjection for every Target
  const fixedNow = new Date("2026-12-12T10:30:00Z");
  for (const desc of ctrl.getTargetDescriptors()) {
    ctrl.setActiveTab(desc.id);
    const fromCtrl = ctrl.getPreviewProjection({ now: fixedNow });
    const direct = buildTargetPreviewProjection(ctrl.spec, desc.id, ctrl.previewScenarioId, {
      columns: ctrl.previewColumns,
      now: fixedNow,
    });
    assert.deepEqual(fromCtrl.rows, direct.rows, `preview rows must match for ${desc.id}`);
    assert.equal(fromCtrl.mode, direct.mode);
    assert.equal(fromCtrl.itemCount, direct.itemCount);
    assert.equal(fromCtrl.budget, direct.budget);
    assert.equal(Object.prototype.hasOwnProperty.call(fromCtrl, "headerCaption"), false);
    assert.equal(fromCtrl.supportsRealTest, direct.supportsRealTest);
  }

  // Invariant: canResetTarget matches adapter.canReset across all Targets before and after Apply
  for (const desc of ctrl.getTargetDescriptors()) {
    const adapter = getAdapter(desc.id);
    assert.equal(
      ctrl.canResetTarget(desc.id),
      adapter.canReset(ctrl.inspections[desc.id], Boolean(ctrl.backupSummaries[desc.id]?.hasOriginal))
    );
  }
  await ctrl.openApplyModal(["claude", "antigravity", "codex", "pi"]);
  const applyRes = await ctrl.confirmApply();
  assert.equal(applyRes.ok, true, applyRes.error);
  for (const desc of ctrl.getTargetDescriptors()) {
    const adapter = getAdapter(desc.id);
    assert.equal(ctrl.canResetTarget(desc.id), true, `${desc.id} should be resettable after Apply`);
    assert.equal(
      ctrl.canResetTarget(desc.id),
      adapter.canReset(ctrl.inspections[desc.id], Boolean(ctrl.backupSummaries[desc.id]?.hasOriginal))
    );
  }
});

test("WorkbenchController end-to-end CAS conflict + refreshApplyModal works uniformly across all 6 Apply and recovery modes", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1710030000000 });
  const claudeCfg = path.join(ports.home(), ".claude", "settings.json");
  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  await fs.writeFile(
    claudeCfg,
    `${JSON.stringify({ statusLine: { type: "command", command: "~/.claude/orig-6mode.sh" } }, null, 2)}\n`,
    "utf8"
  );

  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  async function induceCasAndRecover(label) {
    const cur = JSON.parse(await fs.readFile(claudeCfg, "utf8"));
    await fs.writeFile(
      claudeCfg,
      `${JSON.stringify({ ...cur, casBump: (cur.casBump || 0) + 1 }, null, 2)}\n`,
      "utf8"
    );
    const casOut = await ctrl.confirmApply();
    assert.equal(casOut.ok, false, `${label}: expected CAS failure`);
    assert.equal(casOut.casConflict, true, `${label}: expected casConflict true`);
    assert.equal(ctrl.applyModal.casConflict, true);

    const refreshed = await ctrl.refreshApplyModal();
    assert.ok(refreshed, `${label}: refreshApplyModal must return refreshed transaction`);
    assert.equal(refreshed.casConflict, false);
    assert.equal(refreshed.error, null);
    assert.equal(refreshed.plan.canConfirm, true);

    const okOut = await ctrl.confirmApply();
    assert.equal(okOut.ok, true, `${label}: expected confirm success after refresh: ${okOut.error}`);
    assert.equal(ctrl.applyModal, null);
  }

  // 1) apply
  await ctrl.openApplyModal(["claude", "pi"]);
  await ctrl.toggleApplyTarget("pi");
  assert.deepEqual(ctrl.applyModal.selectedTargets, ["claude"]);
  await induceCasAndRecover("apply");

  // 2) snapshot-apply
  const snap = await ctrl.saveNamedSnapshot({ name: "Six-Mode Snap" });
  ctrl.updateTargetNative("claude", { padding: 3 });
  await ctrl.openApplyModal("claude");
  assert.equal((await ctrl.confirmApply()).ok, true);
  await ctrl.openRestoreAndApplySnapshot(snap.id, ["claude", "pi"]);
  await ctrl.toggleApplyTarget("pi");
  assert.deepEqual(ctrl.applyModal.selectedTargets, ["claude"]);
  await induceCasAndRecover("snapshot-apply");

  // 3) undo
  await ctrl.openUndoLastApplyModal("claude");
  await induceCasAndRecover("undo");
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine.padding, 3);

  // 4) reset
  await ctrl.openResetTargetModal("claude");
  await induceCasAndRecover("reset");
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine, undefined);

  // 5) restore-original
  await ctrl.openRestoreOriginalModal("claude");
  await induceCasAndRecover("restore-original");
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine.command, "~/.claude/orig-6mode.sh");

  // 6) restore-all
  await ctrl.openApplyModal("claude");
  assert.equal((await ctrl.confirmApply()).ok, true);
  await ctrl.openRestoreAllOriginalsModal();
  await induceCasAndRecover("restore-all");
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine.command, "~/.claude/orig-6mode.sh");
});
