import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import { createDefaultSpec, createSegment } from "../mods/status-bar-editor/core/schema.js";
import { TARGET_OPTION_CONSTRAINTS } from "../mods/status-bar-editor/core/capabilities.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { antigravityAdapter } from "../mods/status-bar-editor/core/adapters/antigravity.js";
import {
  getAdapter,
  listTargetDescriptors,
} from "../mods/status-bar-editor/core/adapters/index.js";
import {
  getMockScenariosForTarget,
  getMockPayloadForTarget,
} from "../mods/status-bar-editor/core/mocks.js";
import {
  computeRowBudget,
  displayWidth,
  formatSegment,
  normalizeAntigravityPayload,
  normalizePayload,
  renderStatusBar,
  rowPlainText,
  spansToAnsi,
  stripAnsi,
} from "../mods/status-bar-editor/core/renderer.js";
import { buildManagedRunnerSource } from "../mods/status-bar-editor/core/runtime-bundle.js";
import { createTranslator } from "../mods/status-bar-editor/core/i18n.js";

const en = createTranslator("en").msg;

test("antigravity adapter classifies default, external, legacy boolean, managed, and corrupt JSON states", async (t) => {
  const ports = await createTempHostPorts(t);
  const cfgPath = antigravityAdapter.configPath(ports);
  assert.ok(cfgPath.endsWith("/.gemini/antigravity-cli/settings.json"));

  // Absent file -> default
  const def1 = await antigravityAdapter.inspect(ports);
  assert.equal(def1.adoptionState, "default");
  assert.equal(def1.existed, false);
  assert.equal(def1.statusLine, null);
  assert.equal(def1.usageIndicators, null);

  // Existing file with unrelated settings only -> default
  await fs.mkdir(path.dirname(cfgPath), { recursive: true });
  await fs.writeFile(
    cfgPath,
    JSON.stringify({ theme: "graphite", usageIndicators: ["context", "reset"] }, null, 2),
    "utf8"
  );
  const def2 = await antigravityAdapter.inspect(ports);
  assert.equal(def2.adoptionState, "default");
  assert.equal(def2.existed, true);
  assert.deepEqual(def2.usageIndicators, ["context", "reset"]);

  // Legacy/invalid boolean statusLine -> external + invalidStatusLine flag (never crashes)
  await fs.writeFile(
    cfgPath,
    JSON.stringify({ statusLine: false, customKey: 42 }, null, 2),
    "utf8"
  );
  const legacyBool = await antigravityAdapter.inspect(ports);
  assert.equal(legacyBool.adoptionState, "external");
  assert.equal(legacyBool.invalidStatusLine, true);
  assert.equal(legacyBool.externalCommand, "false");

  // External custom command -> external
  await fs.writeFile(
    cfgPath,
    JSON.stringify({
      statusLine: {
        type: "command",
        command: "/Users/dev/agy-status.sh",
        enabled: true,
        padding: 1,
        stack_with_default: true,
      },
      usageIndicators: ["context", "quota"],
    }, null, 2),
    "utf8"
  );
  const ext = await antigravityAdapter.inspect(ports);
  assert.equal(ext.adoptionState, "external");
  assert.equal(ext.invalidStatusLine, false);
  assert.equal(ext.externalCommand, "/Users/dev/agy-status.sh");
  assert.deepEqual(ext.detectedNative, {
    enabled: true,
    padding: 1,
    stackWithDefault: true,
    usageIndicators: ["context", "quota"],
  });

  // Managed runner -> managed
  const managedCmd = `"/usr/local/bin/node" "${antigravityAdapter.runnerPath(ports)}" --agent=antigravity`;
  await fs.writeFile(
    cfgPath,
    JSON.stringify({
      statusLine: {
        type: "command",
        command: managedCmd,
        enabled: false,
        padding: 2,
        stack_with_default: true,
      },
      usageIndicators: ["quota", "reset"],
    }, null, 2),
    "utf8"
  );
  const mng = await antigravityAdapter.inspect(ports);
  assert.equal(mng.adoptionState, "managed");
  assert.equal(mng.externalCommand, null);
  assert.deepEqual(mng.detectedNative, {
    enabled: false,
    padding: 2,
    stackWithDefault: true,
    usageIndicators: ["quota", "reset"],
  });

  // Corrupt JSON -> error
  await fs.writeFile(cfgPath, "{ broken json", "utf8");
  const errInspect = await antigravityAdapter.inspect(ports);
  assert.equal(errInspect.adoptionState, "error");
  assert.ok(errInspect.error);
});

test("antigravity adapter enforces schema-safe JSON (never boolean statusLine), sanitizes usageIndicators, preserves unknown keys, enforces CAS, and resets cleanly", async (t) => {
  const ports = await createTempHostPorts(t);
  const cfgPath = antigravityAdapter.configPath(ports);
  await fs.mkdir(path.dirname(cfgPath), { recursive: true });

  // Verify enum sanitizer via adapter.normalizeNativeOptions
  assert.deepEqual(TARGET_OPTION_CONSTRAINTS.antigravity.usageIndicators.choices, ["context", "quota", "reset"]);
  assert.deepEqual(
    antigravityAdapter.normalizeNativeOptions({
      usageIndicators: ["context", "invalid", "quota", "context", 123, "reset"],
    }).usageIndicators,
    ["context", "quota", "reset"]
  );
  assert.deepEqual(
    antigravityAdapter.normalizeNativeOptions({ usageIndicators: [] }).usageIndicators,
    []
  );

  // Original file has unknown keys, legacy boolean statusLine, and invalid usageIndicators entry
  const original = {
    mcpServers: { myServer: { command: "node", args: ["server.js"] } },
    permissions: { yolo: false },
    unknownFutureFlag: { nested: [true, "keep-me"] },
    statusLine: false,
    usageIndicators: ["context", "bogus_indicator"],
  };
  await fs.writeFile(cfgPath, `${JSON.stringify(original, null, 2)}\n`, "utf8");

  const spec = createDefaultSpec("2026-12-10T12:00:00.000Z");
  // Even when enabled: false, statusLine MUST remain a schema-valid command object (never boolean)
  spec.targets.antigravity.native = {
    enabled: false,
    padding: 0,
    stackWithDefault: false,
    usageIndicators: ["context", "quota", "bogus"],
  };

  const plan = await antigravityAdapter.planApply(ports, spec);
  assert.equal(plan.canConfirm, true);
  assert.equal(plan.target, "antigravity");
  assert.ok(plan.runtimePath && path.isAbsolute(plan.runtimePath));
  assert.ok(plan.warnings.length >= 1, "expected warning for replacing legacy boolean / invalid usageIndicators");

  const plannedDoc = JSON.parse(plan.nextRawText);
  assert.deepEqual(plannedDoc.mcpServers, original.mcpServers);
  assert.deepEqual(plannedDoc.permissions, original.permissions);
  assert.deepEqual(plannedDoc.unknownFutureFlag, original.unknownFutureFlag);
  assert.equal(typeof plannedDoc.statusLine, "object");
  assert.equal(plannedDoc.statusLine.type, "command");
  assert.equal(plannedDoc.statusLine.enabled, false);
  assert.equal("padding" in plannedDoc.statusLine, false);
  assert.equal("stack_with_default" in plannedDoc.statusLine, false);
  assert.ok(plannedDoc.statusLine.command.includes("--agent=antigravity"));
  assert.deepEqual(plannedDoc.usageIndicators, ["context", "quota"]);

  // Concurrent edit -> CAS conflict must abort without clobbering disk
  const concurrent = { ...original, concurrentEdit: "preserved" };
  await fs.writeFile(cfgPath, `${JSON.stringify(concurrent, null, 2)}\n`, "utf8");
  await assert.rejects(
    () => antigravityAdapter.apply(ports, spec, plan),
    (err) => err && err.code === "CAS_CONFLICT"
  );
  const diskAfterCas = JSON.parse(await fs.readFile(cfgPath, "utf8"));
  assert.equal(diskAfterCas.concurrentEdit, "preserved");

  // Re-plan with enabled=true, padding=2, stackWithDefault=true, usageIndicators=["reset"], plus beforeWriteHook
  spec.targets.antigravity.native = {
    enabled: true,
    padding: 2,
    stackWithDefault: true,
    usageIndicators: ["reset"],
  };
  let hookCalls = 0;
  const plan2 = await antigravityAdapter.planApply(ports, spec);
  const applyRes = await antigravityAdapter.apply(ports, spec, plan2, {
    beforeWriteHook: async ({ target }) => {
      assert.equal(target, "antigravity");
      hookCalls += 1;
    },
  });
  assert.equal(hookCalls, 1);
  assert.equal(applyRes.inspection.adoptionState, "managed");

  const written = JSON.parse(await fs.readFile(cfgPath, "utf8"));
  assert.equal(written.concurrentEdit, "preserved");
  assert.deepEqual(written.unknownFutureFlag, original.unknownFutureFlag);
  assert.equal(written.statusLine.type, "command");
  assert.equal(written.statusLine.enabled, true);
  assert.equal(written.statusLine.padding, 2);
  assert.equal(written.statusLine.stack_with_default, true);
  assert.ok(written.statusLine.command.includes("--agent=antigravity"));
  assert.deepEqual(written.usageIndicators, ["reset"]);

  // Empty usageIndicators round-trips cleanly
  spec.targets.antigravity.native.usageIndicators = [];
  const planEmpty = await antigravityAdapter.planApply(ports, spec);
  await antigravityAdapter.apply(ports, spec, planEmpty);
  const afterEmpty = JSON.parse(await fs.readFile(cfgPath, "utf8"));
  assert.deepEqual(afterEmpty.usageIndicators, []);
  const inspEmpty = await antigravityAdapter.inspect(ports);
  assert.deepEqual(inspEmpty.detectedNative.usageIndicators, []);

  // Reset removes statusLine and usageIndicators while preserving unknown keys
  const resetPlan = await antigravityAdapter.planReset(ports);
  assert.equal(resetPlan.canConfirm, true);
  const resetRes = await antigravityAdapter.reset(ports, resetPlan);
  assert.equal(resetRes.inspection.adoptionState, "default");
  const afterReset = JSON.parse(await fs.readFile(cfgPath, "utf8"));
  assert.equal("statusLine" in afterReset, false);
  assert.equal("usageIndicators" in afterReset, false);
  assert.deepEqual(afterReset.unknownFutureFlag, original.unknownFutureFlag);
  assert.equal(afterReset.concurrentEdit, "preserved");
});

test("adapter registry registers antigravity alongside claude", () => {
  assert.equal(getAdapter("antigravity"), antigravityAdapter);
  const descriptors = listTargetDescriptors();
  const agy = descriptors.find((d) => d.id === "antigravity");
  assert.ok(agy);
  assert.equal(agy.implemented, true);
});

test("antigravity mocks cover all 5 documented scenarios and normalize all Agy telemetry fields including null/absent inputs", () => {
  const agyScenarios = getMockScenariosForTarget("antigravity");
  assert.deepEqual(
    agyScenarios.map((s) => s.id),
    ["idle", "working", "quota_warning", "sandbox", "plan_mode"]
  );

  for (const sc of agyScenarios) {
    const payload = getMockPayloadForTarget("antigravity", sc.id);
    const norm = normalizeAntigravityPayload(payload);
    assert.ok(norm.modelDisplay.length > 0, `expected modelDisplay for ${sc.id}`);
    assert.ok(norm.cwd.length > 0, `expected cwd for ${sc.id}`);
    assert.ok(norm.agentState.length > 0, `expected agentState for ${sc.id}`);
  }

  // Full Antigravity payload with all documented fields
  const fullPayload = {
    cwd: "/Users/dev/my-app",
    session_id: "sess-agy-99",
    conversation_id: "conv-agy-99",
    conversation_title: "Ship Antigravity target",
    model: { id: "gemini-4-neon-high", display_name: "Gemini 4 Neon", effort: "high" },
    workspace: { current_dir: "/Users/dev/my-app/pkg", project_dir: "/Users/dev/my-app" },
    version: "0.9.4",
    context_window: {
      total_input_tokens: 45000,
      total_output_tokens: 9000,
      context_window_size: 200000,
      used_percentage: 27,
      remaining_percentage: 73,
      current_usage: { input_tokens: 30000, output_tokens: 5000 },
    },
    exceeds_200k_tokens: true,
    agent: { name: "antigravity" },
    quota: { used_percentage: 86, remaining_percentage: 14, reset_time: "42m" },
    agent_state: "working",
    vcs: { type: "git", branch: "feat/181-antigravity", dirty: true },
    cycle_mode: "plan",
    sandbox: { enabled: true, mode: "strict" },
    subagents: [
      { id: "sub-1", name: "verifier", state: "working" },
      { id: "sub-2", name: "lint", state: "done" },
    ],
    artifact_count: 3,
    plan_tier: "pro",
    pending_input_count: 2,
    tool_confirmation_pending: true,
    task_count: 4,
    terminal_width: 96,
    vim: { mode: "NORMAL" },
    cost: { total_usd: 0.65, subagent_usd: 0.18, estimated: true },
  };

  const norm = normalizePayload("antigravity", fullPayload);
  assert.equal(norm.modelId, "gemini-4-neon-high");
  assert.equal(norm.modelDisplay, "Gemini 4 Neon");
  assert.equal(norm.effort, "high");
  assert.equal(norm.cwd, "/Users/dev/my-app/pkg");
  assert.equal(norm.sessionName, "Ship Antigravity target");
  assert.equal(norm.version, "0.9.4");
  assert.equal(norm.gitBranch, "feat/181-antigravity");
  assert.equal(norm.gitDirty, true);
  assert.equal(norm.vcsType, "git");
  assert.equal(norm.agentName, "antigravity");
  assert.equal(norm.agentState, "working");
  assert.equal(norm.cycleMode, "plan");
  assert.equal(norm.sandboxEnabled, true);
  assert.equal(norm.subagentsTotal, 2);
  assert.equal(norm.subagentsActive, 1);
  assert.equal(norm.taskCount, 4);
  assert.equal(norm.artifactCount, 3);
  assert.equal(norm.planTier, "pro");
  assert.equal(norm.pendingInputCount, 2);
  assert.equal(norm.toolConfirmationPending, true);
  assert.equal(norm.terminalWidth, 96);
  assert.equal(norm.exceeds200k, true);
  assert.equal(norm.quotaUsedPct, 86);
  assert.equal(norm.quotaRemainingPct, 14);
  assert.equal(norm.quotaReset, "42m");
  assert.equal(norm.costUsd, 0.65);
  assert.equal(norm.subagentCostUsd, 0.18);
  assert.equal(norm.costEstimated, true);
  assert.equal(norm.vimMode, "NORMAL");

  // Null / sparse payload must never throw
  const sparse = normalizeAntigravityPayload({
    model: null,
    context_window: { current_usage: null },
    cost: null,
    quota: null,
    subagents: null,
    sandbox: null,
    vcs: null,
  });
  assert.equal(sparse.modelDisplay, "");
  assert.equal(sparse.costUsd, null);
  assert.equal(sparse.quotaUsedPct, null);
  assert.equal(sparse.subagentsTotal, 0);
  assert.equal(sparse.sandboxEnabled, false);
  assert.equal(sparse.taskCount, null);
  assert.equal(sparse.artifactCount, null);
});

test("renderer formats all Antigravity-specific segments cleanly and applies quota thresholds", () => {
  const spec = createDefaultSpec();
  spec.targets.antigravity.inheritShared = false;
  spec.targets.antigravity.override = {
    separator: "pipe",
    barStyle: "blocks",
    colorMode: "ansi",
    rows: [
      {
        id: "agy-r1",
        left: [
          createSegment("model"),
          createSegment("agent_state"),
          createSegment("cycle_mode"),
          createSegment("sandbox"),
          createSegment("vim_mode"),
        ],
        right: [
          createSegment("subagents"),
          createSegment("tasks_artifacts"),
          createSegment("quota"),
          createSegment("cost"),
        ],
      },
    ],
  };

  const payload = getMockPayloadForTarget("antigravity", "quota_warning", { columns: 140 });
  payload.sandbox = { enabled: true };
  payload.vim = { mode: "NORMAL" };
  payload.subagents = [
    { id: "s1", name: "a", state: "working" },
    { id: "s2", name: "b", state: "working" },
  ];
  payload.task_count = 3;
  payload.artifact_count = 2;

  const state = normalizeAntigravityPayload(payload);
  const rows = renderStatusBar(spec, state, { target: "antigravity", columns: 140, padding: 2 });
  assert.equal(rows.length, 1);
  const text = rowPlainText(rows[0]);

  assert.ok(text.includes("working"), `expected agent_state in "${text}"`);
  assert.ok(text.includes("sandbox"), `expected sandbox in "${text}"`);
  assert.ok(text.includes("NORMAL"), `expected vim_mode in "${text}"`);
  assert.ok(text.includes("sub:2"), `expected subagents in "${text}"`);
  assert.ok(text.includes("tasks:3") && text.includes("art:2"), `expected tasks_artifacts in "${text}"`);
  assert.ok(text.includes("quota 86%"), `expected quota in "${text}"`);

  // Quota at 86% (>= warn 75, < crit 90) should switch to ansi3 warning color
  const quotaSpan = rows[0].find((s) => s.segmentType === "quota");
  assert.ok(quotaSpan);
  assert.equal(quotaSpan.fg, "ansi3");

  // Quota at 95% (>= crit 90) should switch to bold ansi1
  const critState = normalizeAntigravityPayload({ ...payload, quota: { used_percentage: 95 } });
  const critRows = renderStatusBar(spec, critState, { target: "antigravity", columns: 140 });
  const critQuotaSpan = critRows[0].find((s) => s.segmentType === "quota");
  assert.equal(critQuotaSpan.fg, "ansi1");
  assert.equal(critQuotaSpan.bold, true);

  // Absent optional Agy fields produce no crash and omit empty segments cleanly
  const sparseRows = renderStatusBar(spec, normalizeAntigravityPayload({ model: null, quota: null, cost: null }), {
    target: "antigravity",
    columns: 120,
  });
  assert.equal(sparseRows.length, 1);
  assert.equal(rowPlainText(sparseRows[0]), "");
});

test("real node child-process runner handles --agent=antigravity and --target antigravity, respects terminal_width, matches GPUI preview parity, and stays exit-0 resilient", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-agy-runner-"));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const spec = createDefaultSpec();
  spec.targets.antigravity.inheritShared = false;
  spec.targets.antigravity.override = {
    separator: "pipe",
    barStyle: "blocks",
    colorMode: "ansi",
    rows: [
      {
        id: "r1",
        left: [
          createSegment("model"),
          createSegment("agent_state"),
          createSegment("cycle_mode"),
          createSegment("sandbox"),
        ],
        right: [
          createSegment("subagents"),
          createSegment("tasks_artifacts"),
          createSegment("quota"),
          createSegment("context_bar"),
          createSegment("cost"),
        ],
      },
    ],
  };

  const runtimeDir = path.join(dir, "runtime");
  await fs.mkdir(runtimeDir, { recursive: true });
  await fs.writeFile(path.join(dir, "spec.json"), JSON.stringify(spec, null, 2), "utf8");
  const runnerPath = path.join(runtimeDir, "runner.mjs");
  await fs.writeFile(runnerPath, buildManagedRunnerSource(), "utf8");

  const payload = getMockPayloadForTarget("antigravity", "working", { columns: 90 });
  payload.terminal_width = 90;

  const started = Date.now();
  const res = spawnSync(process.execPath, [runnerPath, "--agent=antigravity"], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    timeout: 4500,
    env: { ...process.env, COLUMNS: "160" }, // terminal_width (90) must win over COLUMNS (160) for antigravity
  });
  const elapsedMs = Date.now() - started;

  assert.equal(res.status, 0, res.stderr);
  assert.ok(elapsedMs < 4000, `runner took too long: ${elapsedMs}ms`);

  const expectedRows = renderStatusBar(spec, normalizeAntigravityPayload(payload), {
    target: "antigravity",
    columns: 90,
    padding: 0,
  });
  const expectedAnsi = spansToAnsi(expectedRows, { hyperlinks: false });
  assert.equal(res.stdout.trimEnd(), expectedAnsi);
  const plain = stripAnsi(res.stdout.trimEnd());
  assert.ok(displayWidth(plain) <= computeRowBudget(90, { target: "antigravity" }));

  // Also verify `--target antigravity` alias works identically
  const aliasRes = spawnSync(process.execPath, [runnerPath, "--target", "antigravity"], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    timeout: 4500,
    env: { ...process.env, COLUMNS: "160" },
  });
  assert.equal(aliasRes.status, 0, aliasRes.stderr);
  assert.equal(aliasRes.stdout, res.stdout);

  // Corrupt JSON, null fields, and empty stdin MUST exit 0 (never trigger Agy 30-failure auto-disable)
  for (const badInput of ["", "{bad json", JSON.stringify({ model: null, cost: null, quota: null, subagents: null })]) {
    const badRes = spawnSync(process.execPath, [runnerPath, "--agent=antigravity"], {
      input: badInput,
      encoding: "utf8",
      timeout: 4500,
    });
    assert.equal(badRes.status, 0, `expected exit 0 for bad input ${badInput}`);
  }
});

test("WorkbenchController end-to-end Antigravity inspect, override, native controls, Run Real Test, Apply diff, and CAS conflict", async (t) => {
  const ports = await createTempHostPorts(t);
  const agyCfg = path.join(ports.home(), ".gemini", "antigravity-cli", "settings.json");
  await fs.mkdir(path.dirname(agyCfg), { recursive: true });
  const initialDoc = {
    theme: "dark",
    unknownCustomSetting: { keep: [1, 2, 3] },
    statusLine: { type: "command", command: "/Users/dev/custom-agy.sh", enabled: true },
    usageIndicators: ["context"],
  };
  await fs.writeFile(agyCfg, `${JSON.stringify(initialDoc, null, 2)}\n`, "utf8");

  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();
  assert.equal(ctrl.inspections.antigravity.adoptionState, "external");
  assert.equal(ctrl.inspections.antigravity.externalCommand, "/Users/dev/custom-agy.sh");

  // Switch to Antigravity tab and toggle Inherit Shared off
  ctrl.setActiveTab("antigravity");
  assert.equal(ctrl.getActiveTargetId(), "antigravity");
  ctrl.setTargetInheritShared("antigravity", false);
  assert.equal(ctrl.isEditingTargetOverride(), true);

  // Add Antigravity-specific segments to Antigravity override only (Shared remains untouched)
  const sharedBeforeLen = ctrl.spec.shared.rows[0].left.length;
  ctrl.addSegment(0, "left", "agent_state");
  ctrl.addSegment(0, "left", "sandbox");
  ctrl.addSegment(0, "right", "quota");
  ctrl.addSegment(0, "right", "subagents");
  ctrl.addSegment(0, "right", "tasks_artifacts");
  assert.equal(ctrl.spec.shared.rows[0].left.length, sharedBeforeLen);

  // Update Antigravity native controls (including stack_with_default and usageIndicators validation)
  ctrl.updateTargetNative("antigravity", {
    enabled: false,
    padding: 2,
    stack_with_default: true,
    usageIndicators: ["context", "quota", "reset", "invalid_entry"],
  });
  assert.deepEqual(ctrl.spec.targets.antigravity.native, {
    enabled: false,
    padding: 2,
    stackWithDefault: true,
    usageIndicators: ["context", "quota", "reset"],
  });

  // Preview projection uses Antigravity scenarios & telemetry
  ctrl.setPreviewScenario("sandbox");
  ctrl.setPreviewColumns(120);
  const proj = ctrl.getPreviewProjection();
  assert.equal(proj.targetId, "antigravity");
  assert.equal(proj.scenario.id, "sandbox");
  const projText = rowPlainText(proj.rows[0]);
  assert.ok(projText.includes("sandbox"), `expected sandbox badge in preview: "${projText}"`);
  assert.ok(projText.includes("quota 28%"), `expected quota in preview: "${projText}"`);

  // Run Real Test defaults to active target (antigravity) and does NOT touch settings.json
  const testRes = await ctrl.runRealTest();
  assert.equal(testRes.ok, true, testRes.error || testRes.stderr);
  assert.equal(testRes.exitCode, 0);
  assert.ok(stripAnsi(testRes.stdout).includes("sandbox"));
  assert.deepEqual(JSON.parse(await fs.readFile(agyCfg, "utf8")), initialDoc);

  // Open Apply Modal (defaults to active target: antigravity)
  const modal = await ctrl.openApplyModal();
  assert.equal(modal.targetId, "antigravity");
  assert.equal(modal.plan.canConfirm, true);
  assert.ok(modal.plan.warnings.some((w) => en(w).includes("/Users/dev/custom-agy.sh")));

  // Simulate concurrent disk modification -> CAS conflict
  await fs.writeFile(
    agyCfg,
    `${JSON.stringify({ ...initialDoc, concurrentExternalKey: true }, null, 2)}\n`,
    "utf8"
  );
  const casRes = await ctrl.confirmApply();
  assert.equal(casRes.ok, false);
  assert.equal(casRes.casConflict, true);

  // Refresh Apply Modal and confirm cleanly
  await ctrl.openApplyModal();
  const applyRes = await ctrl.confirmApply();
  assert.equal(applyRes.ok, true);
  assert.equal(ctrl.inspections.antigravity.adoptionState, "managed");

  const finalCfg = JSON.parse(await fs.readFile(agyCfg, "utf8"));
  assert.equal(finalCfg.concurrentExternalKey, true);
  assert.deepEqual(finalCfg.unknownCustomSetting, initialDoc.unknownCustomSetting);
  assert.equal(typeof finalCfg.statusLine, "object");
  assert.equal(finalCfg.statusLine.type, "command");
  assert.equal(finalCfg.statusLine.enabled, false);
  assert.equal(finalCfg.statusLine.padding, 2);
  assert.equal(finalCfg.statusLine.stack_with_default, true);
  assert.ok(finalCfg.statusLine.command.includes("--agent=antigravity"));
  assert.deepEqual(finalCfg.usageIndicators, ["context", "quota", "reset"]);

  // Fresh controller hydrating from disk restores Antigravity override & native options
  const ctrl2 = new WorkbenchController({ ports });
  await ctrl2.hydrate();
  assert.equal(ctrl2.spec.targets.antigravity.inheritShared, false);
  assert.deepEqual(ctrl2.spec.targets.antigravity.native, {
    enabled: false,
    padding: 2,
    stackWithDefault: true,
    usageIndicators: ["context", "quota", "reset"],
  });
  assert.equal(ctrl2.inspections.antigravity.adoptionState, "managed");
});

test("antigravity adapter tolerates mkdir sandbox refusal outside appHome() and runner falls back cleanly when terminal_width is absent", async (t) => {
  const basePorts = await createTempHostPorts(t);
  const cfgPath = antigravityAdapter.configPath(basePorts);
  const sandboxPorts = {
    ...basePorts,
    mkdir: async (dir, opts) => {
      if (!dir.startsWith(basePorts.appHome())) {
        throw new Error("EACCES: outside appHome write sandbox");
      }
      return basePorts.mkdir(dir, opts);
    },
  };

  const spec = createDefaultSpec("2026-12-10T12:00:00.000Z");
  const plan = await antigravityAdapter.planApply(sandboxPorts, spec);
  assert.equal(plan.canConfirm, true);
  const applied = await antigravityAdapter.apply(sandboxPorts, spec, plan);
  assert.equal(applied.inspection.adoptionState, "managed");

  const written = JSON.parse(await fs.readFile(cfgPath, "utf8"));
  assert.equal(written.statusLine.type, "command");
  assert.equal(written.statusLine.enabled, true);
  assert.equal("usageIndicators" in written, false, "clean config should not be polluted with default empty usageIndicators");

  // Runner falls back cleanly to COLUMNS when terminal_width is absent and skips git for non-git vcs.type
  const runnerPath = antigravityAdapter.runnerPath(basePorts);
  const fallbackPayload = {
    cwd: basePorts.home(),
    model: { id: "gemini-4-neon-high", display_name: "Gemini 4 Neon", effort: "high" },
    vcs: { type: "hg" },
    agent_state: "idle",
    context_window: { used_percentage: 20 },
    cost: { total_usd: 0.12, estimated: false },
  };
  const res = spawnSync(process.execPath, [runnerPath, "--agent=antigravity"], {
    input: JSON.stringify(fallbackPayload),
    encoding: "utf8",
    timeout: 4500,
    env: { ...process.env, COLUMNS: "80" },
  });
  assert.equal(res.status, 0, res.stderr);
  const plain = stripAnsi(res.stdout.trimEnd());
  assert.ok(plain.includes("Gemini 4 Neon"), `expected model in output: "${plain}"`);
  assert.ok(displayWidth(plain) <= 80);
});

test("antigravity adapter derives option constraints from capabilities, clamps native patches, and declares 0600 writeOptions", () => {
  assert.deepEqual(TARGET_OPTION_CONSTRAINTS.antigravity.usageIndicators.choices, ["context", "quota", "reset"]);
  assert.deepEqual(antigravityAdapter.writeOptions, { mode: "0600" });

  const patched = antigravityAdapter.normalizeNativeOptions(
    { padding: 99, stack_with_default: true, usageIndicators: ["quota", "bogus", "quota", "reset"] },
    { enabled: false, padding: 1, stackWithDefault: false, usageIndicators: ["context"] }
  );
  assert.deepEqual(patched, {
    enabled: false,
    padding: TARGET_OPTION_CONSTRAINTS.antigravity.padding.max,
    stackWithDefault: true,
    usageIndicators: ["quota", "reset"],
  });

  const partial = antigravityAdapter.normalizeNativeOptions({ padding: -3 }, patched);
  assert.deepEqual(partial, {
    enabled: false,
    padding: TARGET_OPTION_CONSTRAINTS.antigravity.padding.min,
    stackWithDefault: true,
    usageIndicators: ["quota", "reset"],
  });
});

test("Antigravity model display_name with embedded effort never renders duplicate effort in GPUI preview or managed runner", async (t) => {
  // Real Antigravity CLI sends display_name with trailing "(High)" / "(Medium)" / "(XHigh)" alongside model.effort
  const neonHigh = normalizeAntigravityPayload({
    model: { id: "gemini-4-neon-high", display_name: "Gemini 4 Neon (High)", effort: "high" },
  });
  assert.equal(neonHigh.modelDisplay, "Gemini 4 Neon");
  assert.equal(neonHigh.effort, "high");
  assert.equal(
    formatSegment(createSegment("model", { options: { showEffort: true, format: "display" } }), neonHigh, {}).text,
    "Gemini 4 Neon (high)"
  );
  assert.equal(
    formatSegment(createSegment("model", { options: { showEffort: false, format: "display" } }), neonHigh, {}).text,
    "Gemini 4 Neon"
  );
  assert.equal(
    formatSegment(createSegment("model", { options: { showEffort: true, format: "short" } }), neonHigh, {}).text,
    "Gemini (high)"
  );
  assert.equal(
    formatSegment(createSegment("model", { options: { showEffort: false, format: "short" } }), neonHigh, {}).text,
    "Gemini"
  );
  // Raw model.id already encodes effort ("-high" or "(Medium)") -> never append duplicate "(effort)"
  assert.equal(
    formatSegment(createSegment("model", { options: { showEffort: true, format: "id" } }), neonHigh, {}).text,
    "gemini-4-neon-high"
  );

  const argonDocShape = normalizeAntigravityPayload({
    model: { id: "Gemini 4 Argon (Medium)", display_name: "Gemini 4 Argon (Medium)", effort: "medium" },
  });
  assert.equal(argonDocShape.modelDisplay, "Gemini 4 Argon");
  assert.equal(
    formatSegment(createSegment("model", { options: { showEffort: true, format: "display" } }), argonDocShape, {}).text,
    "Gemini 4 Argon (medium)"
  );
  assert.equal(
    formatSegment(createSegment("model", { options: { showEffort: true, format: "id" } }), argonDocShape, {}).text,
    "Gemini 4 Argon (Medium)"
  );

  // xhigh / Extra / Extra High variants deduplicate cleanly
  for (const label of ["Gemini 4 Neon (XHigh)", "Gemini 4 Neon (Extra)", "Gemini 4 Neon (Extra High)"]) {
    const state = normalizeAntigravityPayload({
      model: { id: "gemini-4-neon-xhigh", display_name: label, effort: "xhigh" },
    });
    assert.equal(state.modelDisplay, "Gemini 4 Neon", `expected clean modelDisplay for "${label}"`);
    assert.equal(
      formatSegment(createSegment("model", { options: { showEffort: true } }), state, {}).text,
      "Gemini 4 Neon (xhigh)"
    );
  }

  // Non-effort parentheticals are preserved untouched
  const orchestrator = normalizeAntigravityPayload({
    model: { id: "gemini-pro-orchestrator-neon", display_name: "Orchestrator (Neon)" },
  });
  assert.equal(orchestrator.modelDisplay, "Orchestrator (Neon)");
  assert.equal(
    formatSegment(createSegment("model", { options: { showEffort: true } }), orchestrator, {}).text,
    "Orchestrator (Neon)"
  );

  const thinkingLabel = normalizeAntigravityPayload({
    model: { id: "claude-sonnet-5-5-high", display_name: "Claude Sonnet 5.5 (thinking)", effort: "high" },
  });
  assert.equal(thinkingLabel.modelDisplay, "Claude Sonnet 5.5 (thinking)");
  assert.equal(
    formatSegment(createSegment("model", { options: { showEffort: true } }), thinkingLabel, {}).text,
    "Claude Sonnet 5.5 (thinking) (high)"
  );

  // Un-normalized state passed directly to formatSegment also deduplicates, while effort-free IDs still append effort
  assert.equal(
    formatSegment(
      createSegment("model", { options: { showEffort: true } }),
      { modelId: "gemini-4-neon-high", modelDisplay: "Gemini 4 Neon (High)", effort: "high" },
      {}
    ).text,
    "Gemini 4 Neon (high)"
  );
  assert.equal(
    formatSegment(
      createSegment("model", { options: { showEffort: true, format: "id" } }),
      { modelId: "claude-opus-4-6", modelDisplay: "Opus 4.6", effort: "high" },
      {}
    ).text,
    "claude-opus-4-6 (high)"
  );

  // Every built-in Antigravity mock payload mirrors real CLI display_name("(Effort)") and renders cleanly in runner.mjs
  const spec = createDefaultSpec("2026-12-10T12:00:00.000Z");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-agy-effort-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const runtimeDir = path.join(dir, "runtime");
  await fs.mkdir(runtimeDir, { recursive: true });
  await fs.writeFile(path.join(dir, "spec.json"), JSON.stringify(spec, null, 2), "utf8");
  const runnerPath = path.join(runtimeDir, "runner.mjs");
  await fs.writeFile(runnerPath, buildManagedRunnerSource(), "utf8");

  for (const sc of getMockScenariosForTarget("antigravity")) {
    const payload = getMockPayloadForTarget("antigravity", sc.id);
    assert.match(
      payload.model.display_name,
      /\((Low|Medium|High|XHigh|Max)\)$/,
      `mock scenario "${sc.id}" should mirror real Antigravity CLI display_name effort suffix`
    );
    const res = spawnSync(process.execPath, [runnerPath, "--agent=antigravity", "--no-git"], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      timeout: 4500,
    });
    assert.equal(res.status, 0, res.stderr);
    const plain = stripAnsi(res.stdout.trimEnd());
    assert.ok(plain.includes(`Gemini 4 Neon (${payload.model.effort})`), `expected single effort in "${plain}"`);
    assert.ok(
      !/\((Low|Medium|High|XHigh|Max)\)\s*\((low|medium|high|xhigh|max)\)/i.test(plain),
      `unexpected duplicate effort in "${plain}"`
    );
  }
});
