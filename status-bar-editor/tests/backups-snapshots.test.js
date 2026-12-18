import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import * as backupsMod from "../mods/status-bar-editor/core/backups.js";
import {
  MAX_PRE_APPLY_BACKUPS,
  createBackupStore,
  executeRestoreAllOriginals,
  executeRestorePlan,
  planRestoreFromBackup,
} from "../mods/status-bar-editor/core/backups.js";
import { listAdapters } from "../mods/status-bar-editor/core/adapters/index.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { claudeAdapter } from "../mods/status-bar-editor/core/adapters/claude.js";
import { antigravityAdapter } from "../mods/status-bar-editor/core/adapters/antigravity.js";
import { codexAdapter } from "../mods/status-bar-editor/core/adapters/codex.js";
import { piAdapter } from "../mods/status-bar-editor/core/adapters/pi.js";
import { createDefaultSpec } from "../mods/status-bar-editor/core/schema.js";
import { createTranslator } from "../mods/status-bar-editor/core/i18n.js";

const en = createTranslator("en").msg;

test("Slice 1: Immutable Original Backup captures pre-existing and absent-before-takeover states and never overwrites", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700000000000 });
  const store = createBackupStore(ports);
  const spec = createDefaultSpec();

  // 1. Pre-existing Claude config with external script
  const claudeCfg = claudeAdapter.configPath(ports);
  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  const originalClaudeRaw = `${JSON.stringify({ permissions: { allow: ["Read"] }, statusLine: { type: "command", command: "~/.claude/legacy.sh" } }, null, 2)}\n`;
  await fs.writeFile(claudeCfg, originalClaudeRaw, "utf8");

  const plan1 = await claudeAdapter.planApply(ports, spec);
  const cap1 = await store.captureBackupsBeforeWrite(ports, { target: "claude", plan: plan1, spec });
  assert.equal(cap1.originalCreated, true);
  assert.equal(cap1.historyCount, 1);

  const origClaude1 = await store.readOriginalBackup("claude");
  assert.equal(origClaude1.existed, true);
  assert.equal(origClaude1.content, originalClaudeRaw);
  assert.equal(origClaude1.path, claudeCfg);
  assert.equal(origClaude1.adoptionState, "external");

  // Mutate Claude config via real apply, then capture again — original.json MUST remain immutable!
  await claudeAdapter.apply(ports, spec, plan1);
  const spec2 = createDefaultSpec();
  spec2.targets.claude.native.padding = 3;
  const plan2 = await claudeAdapter.planApply(ports, spec2);
  const cap2 = await store.captureBackupsBeforeWrite(ports, { target: "claude", plan: plan2, spec: spec2 });
  assert.equal(cap2.originalCreated, false);
  assert.equal(cap2.historyCount, 2);

  const origClaude2 = await store.readOriginalBackup("claude");
  assert.equal(origClaude2.content, originalClaudeRaw);
  assert.equal(origClaude2.capturedAt, origClaude1.capturedAt);

  // 2. Absent-before-takeover Pi extension creates existed:false sentinel and keeps it immutable
  const piPlan1 = await piAdapter.planApply(ports, spec);
  const piCap1 = await store.captureBackupsBeforeWrite(ports, { target: "pi", plan: piPlan1, spec });
  assert.equal(piCap1.originalCreated, true);
  const origPi1 = await store.readOriginalBackup("pi");
  assert.equal(origPi1.existed, false);
  assert.equal(origPi1.content, null);
  assert.equal(origPi1.path, piAdapter.configPath(ports));

  await piAdapter.apply(ports, spec, piPlan1);
  const piPlan2 = await piAdapter.planApply(ports, spec2);
  const piCap2 = await store.captureBackupsBeforeWrite(ports, { target: "pi", plan: piPlan2, spec: spec2 });
  assert.equal(piCap2.originalCreated, false);
  const origPi2 = await store.readOriginalBackup("pi");
  assert.equal(origPi2.existed, false);
  assert.equal(origPi2.content, null);
});

test("Slice 1: Rolling Pre-Apply Backup prunes strictly to 20 newest entries across 25 applies", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700000100000 });
  const store = createBackupStore(ports);
  const codexCfg = codexAdapter.configPath(ports);
  await fs.mkdir(path.dirname(codexCfg), { recursive: true });
  const initialToml = '# Initial Codex config\nmodel = "gpt-5"\n';
  await fs.writeFile(codexCfg, initialToml, "utf8");

  assert.equal(MAX_PRE_APPLY_BACKUPS, 20);

  for (let i = 1; i <= 25; i += 1) {
    const spec = createDefaultSpec();
    spec.targets.codex.items = i % 2 === 0 ? ["model", "git-branch"] : ["model-with-reasoning", "current-dir", "git-branch"];
    spec.targets.codex.useColors = i % 2 === 0;
    // Stamp a distinct comment line via file content on each iteration before planning so every backup has unique content
    const preContent = `# Generation ${i}\nmodel = "gpt-5"\n`;
    await fs.writeFile(codexCfg, preContent, "utf8");
    const plan = await codexAdapter.planApply(ports, spec);
    await codexAdapter.apply(ports, spec, plan, {
      beforeWriteHook: async (info) => store.captureBackupsBeforeWrite(ports, info),
    });
  }

  const orig = await store.readOriginalBackup("codex");
  assert.equal(orig.existed, true);
  assert.equal(orig.content, '# Generation 1\nmodel = "gpt-5"\n');

  const history = await store.listPreApplyBackups("codex");
  assert.equal(history.length, 20);
  // Newest first: Generation 25 down to Generation 6
  assert.equal(history[0].content, '# Generation 25\nmodel = "gpt-5"\n');
  assert.equal(history[19].content, '# Generation 6\nmodel = "gpt-5"\n');

  const latest = await store.getLatestPreApplyBackup("codex");
  assert.equal(latest.content, '# Generation 25\nmodel = "gpt-5"\n');

  // Verify on-disk file count in history directory is strictly 20
  const { historyDir } = store.backupPaths("codex");
  const diskFiles = (await fs.readdir(historyDir)).filter((f) => f.endsWith(".json"));
  assert.equal(diskFiles.length, 20);
});

test("Slice 1: CAS conflict before write aborts backup capture so no phantom original or history is written", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700000200000 });
  const store = createBackupStore(ports);
  const agyCfg = antigravityAdapter.configPath(ports);
  await fs.mkdir(path.dirname(agyCfg), { recursive: true });
  await fs.writeFile(agyCfg, '{"theme":"dark"}\n', "utf8");

  const spec = createDefaultSpec();
  const plan = await antigravityAdapter.planApply(ports, spec);

  // Concurrent edit on disk after planApply
  await fs.writeFile(agyCfg, '{"theme":"light"}\n', "utf8");

  await assert.rejects(
    () =>
      antigravityAdapter.apply(ports, spec, plan, {
        beforeWriteHook: async (info) => store.captureBackupsBeforeWrite(ports, info),
      }),
    (err) => err && err.code === "CAS_CONFLICT"
  );

  assert.equal(await store.readOriginalBackup("antigravity"), null);
  assert.deepEqual(await store.listPreApplyBackups("antigravity"), []);
});

test("Slice 1: Named Snapshots save, list newest-first, load, and delete cleanly", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700000300000 });
  const store = createBackupStore(ports);
  const specA = createDefaultSpec();
  specA.shared.separator = "dot";
  const specB = createDefaultSpec();
  specB.shared.separator = "powerline";
  specB.targets.codex.items = ["model", "context-remaining"];

  await assert.rejects(() => store.saveSnapshot({ name: "   ", spec: specA }), /name/i);

  const snapA = await store.saveSnapshot({ name: "Daily Minimal", note: "Clean coding", spec: specA });
  const snapB = await store.saveSnapshot({ name: "Demo Stream", note: "Wide bar", spec: specB });

  const listed = await store.listSnapshots();
  assert.equal(listed.length, 2);
  assert.equal(listed[0].id, snapB.id);
  assert.equal(listed[0].name, "Demo Stream");
  assert.equal(listed[0].note, "Wide bar");
  assert.ok(listed[0].summary.includes("Codex 2"));
  assert.equal(listed[1].id, snapA.id);

  const loadedB = await store.loadSnapshot(snapB.id);
  assert.equal(loadedB.spec.shared.separator, "powerline");
  assert.deepEqual(loadedB.spec.targets.codex.items, ["model", "context-remaining"]);

  await store.deleteSnapshot(snapA.id);
  const afterDelete = await store.listSnapshots();
  assert.equal(afterDelete.length, 1);
  assert.equal(afterDelete[0].id, snapB.id);
  assert.equal(await store.loadSnapshot(snapA.id), null);

  const summaries = await store.getAllBackupSummaries();
  assert.deepEqual(Object.keys(summaries), ["claude", "antigravity", "codex", "pi"]);
});

test("Slice 2: Undo Last Apply and Restore Original across all 4 Targets (exact TOML comment preservation, absent-file removal, and Pi managed-only safety)", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700000400000 });
  const store = createBackupStore(ports);
  const hook = async (info) => store.captureBackupsBeforeWrite(ports, info);

  // Set up realistic initial configs:
  // - Claude: pre-existing external statusLine script
  const claudeCfg = claudeAdapter.configPath(ports);
  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  const origClaude = `${JSON.stringify({ permissions: { allow: ["Bash"] }, statusLine: { type: "command", command: "~/.claude/custom.sh" } }, null, 2)}\n`;
  await fs.writeFile(claudeCfg, origClaude, "utf8");

  // - Antigravity: absent before takeover
  const agyCfg = antigravityAdapter.configPath(ports);

  // - Codex: pre-existing TOML with comments and original [tui]
  const codexCfg = codexAdapter.configPath(ports);
  await fs.mkdir(path.dirname(codexCfg), { recursive: true });
  const origCodex = [
    "# Codex user config header",
    'model = "gpt-5.2"',
    "",
    "[tui]",
    "# Keep my personal status_line comment",
    'status_line = ["model", "git-branch"] # inline note',
    "status_line_use_colors = false",
    "",
    "[mcp_servers.docs]",
    'command = "npx"',
    "",
  ].join("\n");
  await fs.writeFile(codexCfg, origCodex, "utf8");

  // - Pi: absent before takeover, PLUS a peer user extension that must NEVER be touched
  const piPeerExt = path.join(piAdapter.extensionsDir(ports), "user-custom.js");
  await fs.mkdir(path.dirname(piPeerExt), { recursive: true });
  await fs.writeFile(piPeerExt, "export default function () { /* user ext */ }\n", "utf8");

  const spec1 = createDefaultSpec();
  spec1.targets.claude.native.padding = 1;
  spec1.targets.antigravity.native.padding = 1;
  spec1.targets.codex.items = ["model-with-reasoning", "current-dir", "context-remaining"];
  spec1.targets.codex.useColors = true;

  const spec2 = createDefaultSpec();
  spec2.targets.claude.native.padding = 4;
  spec2.targets.antigravity.native.padding = 4;
  spec2.targets.codex.items = ["model", "weekly-limit"];
  spec2.targets.codex.useColors = false;

  // Apply 1 across all 4 targets
  for (const adapter of [claudeAdapter, antigravityAdapter, codexAdapter, piAdapter]) {
    const plan = await adapter.planApply(ports, spec1);
    await adapter.apply(ports, spec1, plan, { beforeWriteHook: hook });
  }
  const claudeAfterApply1 = await fs.readFile(claudeCfg, "utf8");
  const codexAfterApply1 = await fs.readFile(codexCfg, "utf8");

  // Apply 2 across Claude, Antigravity, Codex
  for (const adapter of [claudeAdapter, antigravityAdapter, codexAdapter]) {
    const plan = await adapter.planApply(ports, spec2);
    await adapter.apply(ports, spec2, plan, { beforeWriteHook: hook });
  }

  // Undo Last Apply on Claude -> reverts to Apply 1 state
  const claudeUndoPlan = await planRestoreFromBackup(
    ports,
    claudeAdapter,
    await store.getLatestPreApplyBackup("claude"),
    { mode: "undo" }
  );
  assert.equal(claudeUndoPlan.canConfirm, true);
  assert.equal(claudeUndoPlan.action, "write");
  await executeRestorePlan(ports, claudeAdapter, claudeUndoPlan);
  assert.equal(await fs.readFile(claudeCfg, "utf8"), claudeAfterApply1);

  // Undo Last Apply on Codex -> reverts to Apply 1 state
  const codexUndoPlan = await planRestoreFromBackup(
    ports,
    codexAdapter,
    await store.getLatestPreApplyBackup("codex"),
    { mode: "undo" }
  );
  assert.equal(codexUndoPlan.canConfirm, true);
  await executeRestorePlan(ports, codexAdapter, codexUndoPlan);
  assert.equal(await fs.readFile(codexCfg, "utf8"), codexAfterApply1);

  // Restore Original on Claude -> restores exact external script file
  const claudeOrigPlan = await planRestoreFromBackup(
    ports,
    claudeAdapter,
    await store.readOriginalBackup("claude"),
    { mode: "restore-original" }
  );
  assert.equal(claudeOrigPlan.canConfirm, true);
  await executeRestorePlan(ports, claudeAdapter, claudeOrigPlan);
  assert.equal(await fs.readFile(claudeCfg, "utf8"), origClaude);

  // Restore Original on Antigravity (absent before takeover) -> removes file cleanly
  const agyOrigPlan = await planRestoreFromBackup(
    ports,
    antigravityAdapter,
    await store.readOriginalBackup("antigravity"),
    { mode: "restore-original" }
  );
  assert.equal(agyOrigPlan.canConfirm, true);
  assert.equal(agyOrigPlan.action, "delete");
  await executeRestorePlan(ports, antigravityAdapter, agyOrigPlan);
  assert.equal(await ports.readTextFile(agyCfg), null);

  // Restore Original on Codex -> exact byte-for-byte TOML comments & [tui] preserved
  const codexOrigPlan = await planRestoreFromBackup(
    ports,
    codexAdapter,
    await store.readOriginalBackup("codex"),
    { mode: "restore-original" }
  );
  assert.equal(codexOrigPlan.canConfirm, true);
  await executeRestorePlan(ports, codexAdapter, codexOrigPlan);
  assert.equal(await fs.readFile(codexCfg, "utf8"), origCodex);

  // Pi managed-only safety: if user replaces herdr-status-bar.js with an unmanaged file,
  // restoring absent-before-takeover backup MUST refuse to delete it!
  const piExtPath = piAdapter.configPath(ports);
  await fs.writeFile(piExtPath, "export default function userOwnFooter() {}\n", "utf8");
  const piUnsafePlan = await planRestoreFromBackup(
    ports,
    piAdapter,
    await store.readOriginalBackup("pi"),
    { mode: "restore-original" }
  );
  assert.equal(piUnsafePlan.canConfirm, false);
  assert.ok(piUnsafePlan.errors.some((e) => /managed marker/i.test(en(e))));

  // Re-apply managed Pi extension, then Restore Original removes herdr-status-bar.js while leaving user-custom.js intact
  const piReapply = await piAdapter.planApply(ports, spec1);
  await piAdapter.apply(ports, spec1, piReapply, { beforeWriteHook: hook });
  const piSafePlan = await planRestoreFromBackup(
    ports,
    piAdapter,
    await store.readOriginalBackup("pi"),
    { mode: "restore-original" }
  );
  assert.equal(piSafePlan.canConfirm, true);
  assert.equal(piSafePlan.action, "delete");
  await executeRestorePlan(ports, piAdapter, piSafePlan);
  assert.equal(await ports.readTextFile(piExtPath), null);
  assert.equal(await ports.readTextFile(piPeerExt), "export default function () { /* user ext */ }\n");
});

test("Slice 2: Codex Restore Original preserves unrelated TOML edits made after takeover", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700000500000 });
  const store = createBackupStore(ports);
  const codexCfg = codexAdapter.configPath(ports);
  await fs.mkdir(path.dirname(codexCfg), { recursive: true });
  const origCodex = [
    "# My config",
    'model = "gpt-5"',
    "",
    "[tui]",
    'status_line = ["model", "git-branch"]',
    "status_line_use_colors = false",
    "",
  ].join("\n");
  await fs.writeFile(codexCfg, origCodex, "utf8");

  const spec = createDefaultSpec();
  spec.targets.codex.items = ["model-with-reasoning", "weekly-limit"];
  spec.targets.codex.useColors = true;
  const plan = await codexAdapter.planApply(ports, spec);
  await codexAdapter.apply(ports, spec, plan, {
    beforeWriteHook: async (info) => store.captureBackupsBeforeWrite(ports, info),
  });

  // User later edits unrelated keys outside [tui] status_line
  const afterApply = await fs.readFile(codexCfg, "utf8");
  const withUserEdit = afterApply.replace('model = "gpt-5"', 'model = "o4-mini"') + '\n[profiles.fast]\nmodel = "o4-mini"\n';
  await fs.writeFile(codexCfg, withUserEdit, "utf8");

  const restorePlan = await planRestoreFromBackup(
    ports,
    codexAdapter,
    await store.readOriginalBackup("codex"),
    { mode: "restore-original" }
  );
  assert.equal(restorePlan.canConfirm, true);
  assert.ok(restorePlan.warnings.some((w) => /unrelated/i.test(en(w))));
  await executeRestorePlan(ports, codexAdapter, restorePlan);

  const restoredText = await fs.readFile(codexCfg, "utf8");
  assert.ok(restoredText.includes('model = "o4-mini"'));
  assert.ok(restoredText.includes("[profiles.fast]"));
  const inspected = await codexAdapter.inspect(ports);
  assert.deepEqual(inspected.items, ["model", "git-branch"]);
  assert.equal(inspected.useColors, false);
});

test("Slice 2: CAS conflict refusal on restore (both write and delete) and Restore All Originals partial failure reporting", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700000600000 });
  const store = createBackupStore(ports);
  const hook = async (info) => store.captureBackupsBeforeWrite(ports, info);
  const spec = createDefaultSpec();

  // Pre-seed Claude & Codex; leave Antigravity & Pi absent-before-takeover
  const claudeCfg = claudeAdapter.configPath(ports);
  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  const origClaude = '{"statusLine":{"type":"command","command":"~/.claude/old.sh"}}\n';
  await fs.writeFile(claudeCfg, origClaude, "utf8");

  const codexCfg = codexAdapter.configPath(ports);
  await fs.mkdir(path.dirname(codexCfg), { recursive: true });
  const origCodex = '[tui]\nstatus_line = ["model"]\n';
  await fs.writeFile(codexCfg, origCodex, "utf8");

  for (const adapter of listAdapters()) {
    const plan = await adapter.planApply(ports, spec);
    await adapter.apply(ports, spec, plan, { beforeWriteHook: hook });
  }

  // Single-target CAS conflict on write restore
  const claudePlan = await planRestoreFromBackup(
    ports,
    claudeAdapter,
    await store.readOriginalBackup("claude"),
    { mode: "restore-original" }
  );
  await fs.writeFile(claudeCfg, '{"concurrent":true}\n', "utf8");
  await assert.rejects(
    () => executeRestorePlan(ports, claudeAdapter, claudePlan),
    (err) => err && err.code === "CAS_CONFLICT"
  );

  // Single-target CAS conflict on delete restore (Pi)
  const piPlan = await planRestoreFromBackup(
    ports,
    piAdapter,
    await store.readOriginalBackup("pi"),
    { mode: "restore-original" }
  );
  const piCfg = piAdapter.configPath(ports);
  await fs.writeFile(piCfg, `${await fs.readFile(piCfg, "utf8")}\n// concurrent edit\n`, "utf8");
  await assert.rejects(
    () => executeRestorePlan(ports, piAdapter, piPlan),
    (err) => err && err.code === "CAS_CONFLICT"
  );

  // Plan Restore All Originals across all 4 targets, then trigger concurrent edit on Codex ONLY
  const multiPlan = await store.planRestoreAllOriginals(ports, listAdapters());
  assert.equal(multiPlan.canConfirm, true);
  assert.equal(multiPlan.actionablePlans.length, 4);

  await fs.writeFile(codexCfg, '[tui]\nstatus_line = ["git-branch"]\n# race\n', "utf8");

  const report = await executeRestoreAllOriginals(ports, listAdapters(), multiPlan);
  assert.equal(report.ok, false);
  assert.equal(report.partialFailure, true);
  assert.equal(report.succeededCount, 3);
  assert.equal(report.failedCount, 1);

  const codexOutcome = report.outcomes.find((o) => o.target === "codex");
  assert.equal(codexOutcome.ok, false);
  assert.equal(codexOutcome.casConflict, true);
  assert.ok(codexOutcome.error);

  // The other 3 targets were restored cleanly
  assert.equal(await ports.readTextFile(antigravityAdapter.configPath(ports)), null);
  assert.equal(await ports.readTextFile(piCfg), null);
  const claudeAfter = JSON.parse(await fs.readFile(claudeCfg, "utf8"));
  assert.equal(claudeAfter.statusLine.command, "~/.claude/old.sh");
  assert.equal(claudeAfter.concurrent, true); // unrelated key preserved!
});

test("Slice 3: WorkbenchController end-to-end auto-backups, Snapshots save/load/restore-and-apply/delete, Undo, Restore Original, Reset, and Restore All Originals across all 4 Targets", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700000700000 });

  // Seed initial configs for Claude (external) and Codex (custom comments), leave Antigravity & Pi absent
  const claudeCfg = claudeAdapter.configPath(ports);
  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  const origClaude = `${JSON.stringify({ permissions: { allow: ["Read"] }, statusLine: { type: "command", command: "~/.claude/orig.sh" } }, null, 2)}\n`;
  await fs.writeFile(claudeCfg, origClaude, "utf8");

  const codexCfg = codexAdapter.configPath(ports);
  await fs.mkdir(path.dirname(codexCfg), { recursive: true });
  const origCodex = '# Personal Codex\nmodel = "gpt-5"\n\n[tui]\n# comment\nstatus_line = ["model", "current-dir"]\n';
  await fs.writeFile(codexCfg, origCodex, "utf8");

  const hookCalls = [];
  const ctrl = new WorkbenchController({
    ports,
    beforeWriteHook: async ({ target }) => {
      hookCalls.push(target);
    },
  });
  await ctrl.hydrate();
  assert.equal(ctrl.backupSummaries.claude.hasOriginal, false);
  assert.deepEqual(ctrl.snapshots, []);

  // Save Snapshot "Initial Balanced"
  const snap1 = await ctrl.saveNamedSnapshot({ name: "Initial Balanced", note: "Default layout" });
  assert.equal(ctrl.snapshots.length, 1);
  assert.equal(ctrl.snapshots[0].id, snap1.id);

  // Apply across all 4 targets via WorkbenchController -> auto-captures immutable Original + Pre-Apply Backups
  ctrl.loadPreset("powerline");
  ctrl.spec.targets.claude.native.padding = 2;
  ctrl.spec.targets.codex.items = ["model-with-reasoning", "git-branch", "context-remaining"];

  for (const target of ["claude", "antigravity", "codex", "pi"]) {
    await ctrl.openApplyModal(target);
    const res = await ctrl.confirmApply();
    assert.equal(res.ok, true, res.error);
  }
  assert.deepEqual(hookCalls, ["claude", "antigravity", "codex", "pi"]);

  for (const target of ["claude", "antigravity", "codex", "pi"]) {
    assert.equal(ctrl.backupSummaries[target].hasOriginal, true);
    assert.equal(ctrl.backupSummaries[target].preApplyCount, 1);
  }

  // Save second Snapshot "Powerline Setup"
  const snap2 = await ctrl.saveNamedSnapshot({ name: "Powerline Setup", note: "Dense daily" });
  assert.equal(ctrl.snapshots.length, 2);

  // Mutate draft + Apply to Claude a second time (now 2 pre-apply backups on Claude)
  ctrl.updateTargetNative("claude", { padding: 5 });
  await ctrl.openApplyModal("claude");
  assert.equal((await ctrl.confirmApply()).ok, true);
  assert.equal(ctrl.backupSummaries.claude.preApplyCount, 2);
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine.padding, 5);

  // Load Draft from Snapshot 1 ("Initial Balanced") -> MUST NOT touch any Target config on disk!
  const claudeBeforeLoad = await fs.readFile(claudeCfg, "utf8");
  const codexBeforeLoad = await fs.readFile(codexCfg, "utf8");
  const loaded = await ctrl.loadSnapshotIntoDraft(snap1.id);
  assert.equal(loaded.ok, true);
  assert.equal(ctrl.spec.shared.separator, "pipe");
  assert.equal(ctrl.spec.targets.claude.native.padding, 0);
  assert.equal(await fs.readFile(claudeCfg, "utf8"), claudeBeforeLoad);
  assert.equal(await fs.readFile(codexCfg, "utf8"), codexBeforeLoad);

  // Restore & Apply Snapshot 2 ("Powerline Setup") -> defaults to all currently managed targets (all 4!)
  const snapModal = await ctrl.openRestoreAndApplySnapshot(snap2.id);
  assert.equal(snapModal.mode, "snapshot-apply");
  assert.deepEqual(snapModal.selectedTargets, ["claude", "antigravity", "codex", "pi"]);
  // Toggle Pi off so only claude, antigravity, codex are applied
  await ctrl.toggleApplyTarget("pi");
  assert.deepEqual(ctrl.applyModal.selectedTargets, ["claude", "antigravity", "codex"]);

  const snapApplyRes = await ctrl.confirmApply();
  assert.equal(snapApplyRes.ok, true, snapApplyRes.error);
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine.padding, 2);
  assert.equal(ctrl.backupSummaries.claude.preApplyCount, 3);
  assert.equal(ctrl.backupSummaries.antigravity.preApplyCount, 2);
  assert.equal(ctrl.backupSummaries.codex.preApplyCount, 2);
  assert.equal(ctrl.backupSummaries.pi.preApplyCount, 1);

  // Undo Last Apply on Claude via modal -> returns padding from 2 back to 5
  const undoModal = await ctrl.openUndoLastApplyModal("claude");
  assert.equal(undoModal.mode, "undo");
  assert.equal(undoModal.plan.canConfirm, true);
  assert.equal((await ctrl.confirmApply()).ok, true);
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine.padding, 5);

  // Reset to Default on Antigravity via modal -> removes statusLine & usageIndicators while keeping original.json intact!
  const resetModal = await ctrl.openResetTargetModal("antigravity");
  assert.equal(resetModal.mode, "reset");
  assert.equal(resetModal.plan.canConfirm, true);
  assert.equal((await ctrl.confirmApply()).ok, true);
  assert.equal(ctrl.inspections.antigravity.adoptionState, "default");
  assert.equal(ctrl.backupSummaries.antigravity.hasOriginal, true);

  // CAS conflict on Restore Original modal -> surfaces casConflict: true, then refreshApplyModal recovers cleanly
  await ctrl.openRestoreOriginalModal("claude");
  await fs.writeFile(
    claudeCfg,
    `${JSON.stringify({ permissions: { allow: ["Read"] }, extraFlag: 42, statusLine: { type: "command", command: "x" } }, null, 2)}\n`,
    "utf8"
  );
  const casRes = await ctrl.confirmApply();
  assert.equal(casRes.ok, false);
  assert.equal(casRes.casConflict, true);
  assert.equal(ctrl.applyModal.casConflict, true);

  await ctrl.refreshApplyModal();
  assert.equal(ctrl.applyModal.casConflict, false);
  assert.equal((await ctrl.confirmApply()).ok, true);
  const claudeRestored = JSON.parse(await fs.readFile(claudeCfg, "utf8"));
  assert.equal(claudeRestored.statusLine.command, "~/.claude/orig.sh");
  assert.equal(claudeRestored.extraFlag, 42);

  // Restore All Originals across remaining backed-up targets (antigravity, codex, pi)
  const restoreAllModal = await ctrl.openRestoreAllOriginalsModal();
  assert.equal(restoreAllModal.mode, "restore-all");
  assert.equal(restoreAllModal.plan.canConfirm, true);
  const allRes = await ctrl.confirmApply();
  assert.equal(allRes.ok, true, allRes.error);
  assert.equal(await fs.readFile(codexCfg, "utf8"), origCodex);
  assert.equal(await ports.readTextFile(antigravityAdapter.configPath(ports)), null);
  assert.equal(await ports.readTextFile(piAdapter.configPath(ports)), null);

  // Delete Snapshot 1
  const delRes = await ctrl.deleteNamedSnapshot(snap1.id);
  assert.equal(delRes.ok, true);
  assert.equal(ctrl.snapshots.length, 1);
  assert.equal(ctrl.snapshots[0].id, snap2.id);

  // Drawer open/close state
  await ctrl.openSnapshotsDrawer();
  assert.equal(ctrl.snapshotsDrawerOpen, true);
  ctrl.closeSnapshotsDrawer();
  assert.equal(ctrl.snapshotsDrawerOpen, false);
});

test("Slice 3b: WorkbenchController Reset to Default across all 4 Targets (keeping original.json intact) and Restore All Originals partial CAS failure", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700000800000 });
  const claudeCfg = claudeAdapter.configPath(ports);
  const agyCfg = antigravityAdapter.configPath(ports);
  const codexCfg = codexAdapter.configPath(ports);
  const piCfg = piAdapter.configPath(ports);

  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  await fs.writeFile(claudeCfg, '{"permissions":{"allow":["Read"]}}\n', "utf8");
  await fs.mkdir(path.dirname(agyCfg), { recursive: true });
  await fs.writeFile(agyCfg, '{"theme":"dark"}\n', "utf8");
  await fs.mkdir(path.dirname(codexCfg), { recursive: true });
  await fs.writeFile(codexCfg, '# Keep me\nmodel = "gpt-5"\n', "utf8");

  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  // Apply to all 4 targets
  for (const target of ["claude", "antigravity", "codex", "pi"]) {
    await ctrl.openApplyModal(target);
    assert.equal((await ctrl.confirmApply()).ok, true);
  }

  // Reset all 4 targets via openResetTargetModal -> confirmApply, verifying original.json stays intact
  for (const target of ["claude", "antigravity", "codex", "pi"]) {
    const modal = await ctrl.openResetTargetModal(target);
    assert.equal(modal.mode, "reset");
    assert.equal(modal.plan.canConfirm, true, `${target} reset should be confirmable`);
    const outcome = await ctrl.confirmApply();
    assert.equal(outcome.ok, true, outcome.error);
    assert.equal(ctrl.inspections[target].adoptionState, "default");
    assert.equal(ctrl.backupSummaries[target].hasOriginal, true);
  }
  assert.equal(await ports.readTextFile(piCfg), null);
  assert.equal(JSON.parse(await fs.readFile(claudeCfg, "utf8")).statusLine, undefined);
  assert.equal(JSON.parse(await fs.readFile(agyCfg, "utf8")).statusLine, undefined);
  assert.equal(JSON.parse(await fs.readFile(agyCfg, "utf8")).usageIndicators, undefined);
  assert.ok((await fs.readFile(codexCfg, "utf8")).includes('# Keep me'));
  assert.equal((await fs.readFile(codexCfg, "utf8")).includes("status_line"), false);

  // Re-apply Claude + Codex, open Restore All Originals, mutate Codex concurrently to verify partial failure reporting
  for (const target of ["claude", "codex"]) {
    await ctrl.openApplyModal(target);
    assert.equal((await ctrl.confirmApply()).ok, true);
  }
  await ctrl.openRestoreAllOriginalsModal();
  await fs.writeFile(codexCfg, '# Concurrent edit\nmodel = "o3"\n[tui]\nstatus_line = ["model"]\n', "utf8");

  const partial = await ctrl.confirmApply();
  assert.equal(partial.ok, false);
  assert.equal(partial.partialFailure, true);
  assert.equal(partial.casConflict, true);
  assert.ok(ctrl.applyModal && ctrl.applyModal.casConflict);
  assert.ok(Array.isArray(ctrl.applyModal.outcomes));
  assert.equal(ctrl.applyModal.outcomes.find((o) => o.target === "claude").ok, true);
  assert.equal(ctrl.applyModal.outcomes.find((o) => o.target === "codex").casConflict, true);
});

test("Slice 3c: Undo Last Apply removes newly created absent-before-takeover Target file and enforces Pi managed-only safety", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700000900000 });
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  // First Apply to Antigravity & Pi when neither config existed before
  await ctrl.openApplyModal("antigravity");
  assert.equal((await ctrl.confirmApply()).ok, true);
  await ctrl.openApplyModal("pi");
  assert.equal((await ctrl.confirmApply()).ok, true);

  assert.ok(await ports.readTextFile(antigravityAdapter.configPath(ports)));
  assert.ok(await ports.readTextFile(piAdapter.configPath(ports)));

  // Undo Last Apply on Antigravity deletes the newly created settings.json
  const agyUndo = await ctrl.openUndoLastApplyModal("antigravity");
  assert.equal(agyUndo.plan.action, "delete");
  assert.equal((await ctrl.confirmApply()).ok, true);
  assert.equal(await ports.readTextFile(antigravityAdapter.configPath(ports)), null);

  // If user overwrites Pi extension with an unmanaged script, Undo Last Apply refuses to delete it
  const piCfg = piAdapter.configPath(ports);
  await fs.writeFile(piCfg, "export default function custom() {}\n", "utf8");
  const piUnsafeUndo = await ctrl.openUndoLastApplyModal("pi");
  assert.equal(piUnsafeUndo.plan.canConfirm, false);
  assert.ok(piUnsafeUndo.plan.errors.some((e) => /managed marker/i.test(en(e))));
  ctrl.closeApplyModal();

  // Re-apply managed Pi extension (now Pre-Apply has existed:true with custom()),
  // Undo Last Apply restores user's custom script verbatim!
  await ctrl.openApplyModal("pi");
  assert.equal((await ctrl.confirmApply()).ok, true);
  const piSafeUndo = await ctrl.openUndoLastApplyModal("pi");
  assert.equal(piSafeUndo.plan.canConfirm, true);
  assert.equal(piSafeUndo.plan.action, "write");
  assert.equal((await ctrl.confirmApply()).ok, true);
  assert.equal(await fs.readFile(piCfg, "utf8"), "export default function custom() {}\n");
});

test("Slice 4: backups.js delegates extractBackupFragment, mergeBackupRestore, validateRestoreDelete, and writeOptions through the Target adapter seam", async (t) => {
  const ports = await createTempHostPorts(t, { nowStart: 1700001000000 });
  const cfgPath = path.join(ports.home(), ".mock-target", "settings.json");
  await fs.mkdir(path.dirname(cfgPath), { recursive: true });
  await fs.writeFile(cfgPath, '{"before":true}\n', "utf8");

  const calls = {
    extractBackupFragment: 0,
    mergeBackupRestore: 0,
    validateRestoreDelete: 0,
    writeOptionsSeen: null,
  };

  const trackedPorts = {
    ...ports,
    writeTextFile: async (filePath, text, expected, writeOpts) => {
      if (filePath === cfgPath) calls.writeOptionsSeen = writeOpts ?? null;
      return ports.writeTextFile(filePath, text, expected, writeOpts);
    },
  };

  const mockAdapter = {
    id: "antigravity",
    fullName: "Mock Delegated Target",
    writeOptions: { mode: "0600" },
    configPath: () => cfgPath,
    async inspect(p) {
      const rawText = await p.readTextFile(cfgPath);
      return {
        target: "antigravity",
        configPath: cfgPath,
        existed: rawText !== null,
        rawText,
        adoptionState: rawText !== null ? "managed" : "default",
      };
    },
    extractBackupFragment(inspection) {
      calls.extractBackupFragment += 1;
      return { customTag: "delegated-fragment", existed: inspection.existed };
    },
    mergeBackupRestore(inspection, backup) {
      calls.mergeBackupRestore += 1;
      if (!backup.existed) {
        return { action: "delete", nextRawText: "", warnings: [], errors: [] };
      }
      return {
        action: "write",
        nextRawText: `/* merged */ ${backup.content}`,
        warnings: ["delegated merge warning"],
        errors: [],
      };
    },
    validateRestoreDelete(currentRaw, filePath) {
      calls.validateRestoreDelete += 1;
      if (currentRaw && currentRaw.includes("PROTECTED")) {
        return { ok: false, error: `Refused delegated delete on ${filePath}` };
      }
      return { ok: true };
    },
  };

  const trackedStore = createBackupStore(trackedPorts);
  const inspection = await mockAdapter.inspect(trackedPorts);
  await trackedStore.captureBackupsBeforeWrite(trackedPorts, {
    target: "antigravity",
    adapter: mockAdapter,
    plan: { configPath: cfgPath, expectedRawText: inspection.rawText, inspection },
  });
  assert.equal(calls.extractBackupFragment, 1);
  const original = await trackedStore.readOriginalBackup("antigravity");
  assert.deepEqual(original.fragment, { customTag: "delegated-fragment", existed: true });

  // Restore write delegates mergeBackupRestore + adapter.writeOptions ({ mode: "0600" })
  const writePlan = await planRestoreFromBackup(trackedPorts, mockAdapter, original);
  assert.equal(calls.mergeBackupRestore, 1);
  assert.equal(writePlan.canConfirm, true);
  assert.deepEqual(writePlan.warnings, ["delegated merge warning"]);
  await executeRestorePlan(trackedPorts, mockAdapter, writePlan);
  assert.deepEqual(calls.writeOptionsSeen, { mode: "0600" });
  assert.equal(await fs.readFile(cfgPath, "utf8"), '/* merged */ {"before":true}\n');

  // Restoring onto an absent file creates it with exact 0600 mode via adapter.writeOptions
  await fs.rm(cfgPath, { force: true });
  const recreatePlan = await planRestoreFromBackup(trackedPorts, mockAdapter, original);
  assert.equal(recreatePlan.canConfirm, true);
  await executeRestorePlan(trackedPorts, mockAdapter, recreatePlan);
  assert.equal((await fs.stat(cfgPath)).mode & 0o777, 0o600);

  // Restore delete delegates validateRestoreDelete (refusal & success)
  await fs.writeFile(cfgPath, "PROTECTED", "utf8");
  const deletePlan = await planRestoreFromBackup(trackedPorts, mockAdapter, { ...original, existed: false, content: null });
  assert.equal(deletePlan.action, "delete");
  await assert.rejects(
    () => executeRestorePlan(trackedPorts, mockAdapter, deletePlan),
    /Refused delegated delete/i
  );
  assert.equal(calls.validateRestoreDelete, 1);

  await fs.writeFile(cfgPath, "DISPOSABLE", "utf8");
  const deletePlan2 = await planRestoreFromBackup(trackedPorts, mockAdapter, { ...original, existed: false, content: null });
  await executeRestorePlan(trackedPorts, mockAdapter, deletePlan2);
  assert.equal(calls.validateRestoreDelete, 2);
  assert.equal(await ports.readTextFile(cfgPath), null);
});

test("createBackupStore: forHost scopes Target Backups and planRestoreAllOriginals strictly per host slug while sharing Snapshots", async (t) => {
  const storagePorts = await createTempHostPorts(t, { nowStart: 1710010000000 });
  const localTargetPorts = storagePorts;
  const hostAPorts = await createTempHostPorts(t, { nowStart: 1710010100000 });
  const hostBPorts = await createTempHostPorts(t, { nowStart: 1710010200000 });

  const localStore = createBackupStore(storagePorts);
  const hostAStore = localStore.forHost("host-a");
  const hostBStore = hostAStore.forHost("host-b");
  const backToLocal = hostBStore.forHost(null);

  assert.equal(localStore.hostSlug, null);
  assert.equal(hostAStore.hostSlug, "host-a");
  assert.equal(hostBStore.hostSlug, "host-b");
  assert.equal(backToLocal.hostSlug, null);

  // Local preserves v1 backups/<target>/ layout; remotes use hosts/<slug>/backups/<target>/
  assert.match(localStore.backupPaths("claude").originalPath, /\/backups\/claude\/original\.json$/);
  assert.doesNotMatch(localStore.backupPaths("claude").originalPath, /\/hosts\//);
  assert.match(hostAStore.backupPaths("claude").originalPath, /\/hosts\/host-a\/backups\/claude\/original\.json$/);
  assert.match(hostBStore.backupPaths("claude").originalPath, /\/hosts\/host-b\/backups\/claude\/original\.json$/);

  // Seed distinct Claude configs on Local and Host A (Host B untouched)
  const localCfg = claudeAdapter.configPath(localTargetPorts);
  const hostACfg = claudeAdapter.configPath(hostAPorts);
  await fs.mkdir(path.dirname(localCfg), { recursive: true });
  await fs.mkdir(path.dirname(hostACfg), { recursive: true });
  const localOrigText = `${JSON.stringify({ statusLine: { type: "command", command: "~/local-orig.sh" } }, null, 2)}\n`;
  const hostAOrigText = `${JSON.stringify({ statusLine: { type: "command", command: "~/host-a-orig.sh" } }, null, 2)}\n`;
  await fs.writeFile(localCfg, localOrigText, "utf8");
  await fs.writeFile(hostACfg, hostAOrigText, "utf8");

  const spec = createDefaultSpec();
  const localPlan = await claudeAdapter.planApply(localTargetPorts, spec);
  await claudeAdapter.apply(localTargetPorts, spec, localPlan, {
    beforeWriteHook: (info) => localStore.captureBackupsBeforeWrite(localTargetPorts, { ...info, reason: "apply" }),
  });

  const hostAPlan = await claudeAdapter.planApply(hostAPorts, spec);
  await claudeAdapter.apply(hostAPorts, spec, hostAPlan, {
    beforeWriteHook: (info) => hostAStore.captureBackupsBeforeWrite(hostAPorts, { ...info, reason: "apply" }),
  });

  // Backups are strictly isolated per host slug
  assert.equal((await localStore.readOriginalBackup("claude")).content, localOrigText);
  assert.equal((await hostAStore.readOriginalBackup("claude")).content, hostAOrigText);
  assert.equal(await hostBStore.readOriginalBackup("claude"), null);

  // planRestoreAllOriginals on each store sees ONLY that host's backups
  const adapters = listAdapters();
  const hostARestoreAll = await hostAStore.planRestoreAllOriginals(hostAPorts, adapters);
  assert.equal(hostARestoreAll.canConfirm, true);
  assert.equal(hostARestoreAll.actionablePlans.length, 1);
  assert.equal(hostARestoreAll.actionablePlans[0].backup.content, hostAOrigText);

  const hostBRestoreAll = await hostBStore.planRestoreAllOriginals(hostBPorts, adapters);
  assert.equal(hostBRestoreAll.canConfirm, false);
  assert.equal(hostBRestoreAll.actionablePlans.length, 0);

  // Snapshots saved via any host store are visible across all hosts
  const savedSnap = await hostAStore.saveSnapshot({ name: "Cross-Host Shared", spec });
  assert.equal((await localStore.listSnapshots()).some((s) => s.id === savedSnap.id), true);
  assert.equal((await hostBStore.listSnapshots()).some((s) => s.id === savedSnap.id), true);
  assert.equal((await backToLocal.loadSnapshot(savedSnap.id)).name, "Cross-Host Shared");
});

test("backups export surface invariant: internal standalone helpers remain private behind createBackupStore", () => {
  assert.deepEqual(Object.keys(backupsMod).sort(), [
    "MAX_PRE_APPLY_BACKUPS",
    "TARGET_IDS",
    "createBackupStore",
    "executeRestoreAllOriginals",
    "executeRestorePlan",
    "planRestoreFromBackup",
  ]);
});
