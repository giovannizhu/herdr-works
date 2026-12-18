import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import { createDefaultSpec } from "../mods/status-bar-editor/core/schema.js";
import { TARGET_OPTION_CONSTRAINTS } from "../mods/status-bar-editor/core/capabilities.js";
import { resolveNodeRuntime } from "../mods/status-bar-editor/core/host-scripts.js";
import { claudeAdapter } from "../mods/status-bar-editor/core/adapters/claude.js";
import {
  getAdapter,
  listAdapters,
  listTargetDescriptors,
} from "../mods/status-bar-editor/core/adapters/index.js";
import { createTranslator } from "../mods/status-bar-editor/core/i18n.js";

const en = createTranslator("en").msg;

test("claude adapter classifies default, external, managed, and corrupt JSON adoption states", async (t) => {
  const ports = await createTempHostPorts(t);
  const cfgPath = claudeAdapter.configPath(ports);

  // Absent file -> default
  const def1 = await claudeAdapter.inspect(ports);
  assert.equal(def1.adoptionState, "default");
  assert.equal(def1.existed, false);

  // File without statusLine -> default
  await fs.mkdir(path.dirname(cfgPath), { recursive: true });
  await fs.writeFile(cfgPath, JSON.stringify({ permissions: { allow: ["Bash"] } }, null, 2), "utf8");
  const def2 = await claudeAdapter.inspect(ports);
  assert.equal(def2.adoptionState, "default");
  assert.equal(def2.existed, true);

  // External custom command -> external with command surfaced
  await fs.writeFile(
    cfgPath,
    JSON.stringify({ statusLine: { type: "command", command: "~/.claude/my-statusline.sh" } }, null, 2),
    "utf8"
  );
  const ext = await claudeAdapter.inspect(ports);
  assert.equal(ext.adoptionState, "external");
  assert.equal(ext.externalCommand, "~/.claude/my-statusline.sh");

  // Managed runner -> managed
  const managedCmd = `"/usr/local/bin/node" "${claudeAdapter.runnerPath(ports)}" --agent=claude`;
  await fs.writeFile(
    cfgPath,
    JSON.stringify({ statusLine: { type: "command", command: managedCmd, padding: 1 } }, null, 2),
    "utf8"
  );
  const mng = await claudeAdapter.inspect(ports);
  assert.equal(mng.adoptionState, "managed");
  assert.equal(mng.externalCommand, null);

  // Corrupt JSON -> error
  await fs.writeFile(cfgPath, "{ invalid json", "utf8");
  const errInspect = await claudeAdapter.inspect(ports);
  assert.equal(errInspect.adoptionState, "error");
  assert.ok(errInspect.error);
});

test("claude adapter surgically merges statusLine preserving unrelated keys, omits zero/false optional props, and enforces CAS", async (t) => {
  const ports = await createTempHostPorts(t);
  const cfgPath = claudeAdapter.configPath(ports);
  await fs.mkdir(path.dirname(cfgPath), { recursive: true });

  const original = {
    permissions: { allow: ["Read", "Edit"], deny: ["Bash(rm -rf *)"] },
    hooks: { PreToolUse: [{ matcher: "Bash", hooks: [] }] },
    mcpServers: { docs: { command: "npx", args: ["-y", "docs-mcp"] } },
    customUnknownKey: { nested: [1, 2, 3] },
    statusLine: { type: "command", command: "/Users/dev/custom.sh" },
  };
  await fs.writeFile(cfgPath, `${JSON.stringify(original, null, 2)}\n`, "utf8");

  const spec = createDefaultSpec("2026-12-10T12:00:00.000Z");
  // Default native options (0 / false) should be omitted cleanly
  const plan = await claudeAdapter.planApply(ports, spec);
  assert.equal(plan.canConfirm, true);
  assert.ok(plan.runtimePath && path.isAbsolute(plan.runtimePath));
  assert.ok(plan.warnings.some((w) => en(w).includes("/Users/dev/custom.sh")));
  assert.ok(plan.diffLines.some((l) => l.kind === "remove" && l.text.includes("/Users/dev/custom.sh")));
  assert.ok(plan.diffLines.some((l) => l.kind === "add" && l.text.includes("--agent=claude")));

  const plannedObj = JSON.parse(plan.nextRawText);
  assert.deepEqual(plannedObj.permissions, original.permissions);
  assert.deepEqual(plannedObj.hooks, original.hooks);
  assert.deepEqual(plannedObj.mcpServers, original.mcpServers);
  assert.deepEqual(plannedObj.customUnknownKey, original.customUnknownKey);
  assert.equal("padding" in plannedObj.statusLine, false);
  assert.equal("refreshInterval" in plannedObj.statusLine, false);
  assert.equal("hideVimModeIndicator" in plannedObj.statusLine, false);

  // Concurrent edit before confirm must fail with CAS_CONFLICT and NOT clobber disk
  const concurrent = { ...original, externalConcurrentEdit: true };
  await fs.writeFile(cfgPath, `${JSON.stringify(concurrent, null, 2)}\n`, "utf8");
  await assert.rejects(
    () => claudeAdapter.apply(ports, spec, plan),
    (err) => err && err.code === "CAS_CONFLICT"
  );
  const afterConflict = JSON.parse(await fs.readFile(cfgPath, "utf8"));
  assert.equal(afterConflict.externalConcurrentEdit, true);

  // Re-plan with non-zero Claude native options and apply cleanly
  spec.targets.claude.native = { padding: 2, refreshInterval: 5, hideVimModeIndicator: true };
  const plan2 = await claudeAdapter.planApply(ports, spec);
  const result = await claudeAdapter.apply(ports, spec, plan2);
  assert.equal(result.inspection.adoptionState, "managed");

  const written = JSON.parse(await fs.readFile(cfgPath, "utf8"));
  assert.equal(written.externalConcurrentEdit, true);
  assert.deepEqual(written.mcpServers, original.mcpServers);
  assert.equal(written.statusLine.type, "command");
  assert.equal(written.statusLine.padding, 2);
  assert.equal(written.statusLine.refreshInterval, 5);
  assert.equal(written.statusLine.hideVimModeIndicator, true);
  assert.ok(written.statusLine.command.includes(plan2.runtimePath));
  assert.ok(written.statusLine.command.includes("--agent=claude"));

  // Spec & Managed Runner exist on disk
  const savedSpec = JSON.parse(await fs.readFile(claudeAdapter.specPath(ports), "utf8"));
  assert.equal(savedSpec.version, 1);
  const savedRunner = await fs.readFile(claudeAdapter.runnerPath(ports), "utf8");
  assert.ok(savedRunner.includes("managed-runner v1"));
});

test("resolveNodeRuntime surfaces clear actionable error when neither node nor bun is discoverable", async (t) => {
  const ports = await createTempHostPorts(t, {
    execOverride: async () => ({ code: 1, stdout: "", stderr: "" }),
  });

  const resolved = await resolveNodeRuntime(ports);
  assert.equal(resolved.runtimePath, null);
  assert.ok(resolved.error && /node/i.test(en(resolved.error)));

  const spec = createDefaultSpec();
  const plan = await claudeAdapter.planApply(ports, spec);
  assert.equal(plan.canConfirm, false);
  assert.ok(plan.errors.some((e) => /node/i.test(en(e))));
});

test("resolveNodeRuntime falls back cleanly to bun when node is absent", async (t) => {
  const ports = await createTempHostPorts(t, {
    execOverride: async () => ({ code: 0, stdout: "bun|/opt/homebrew/bin/bun\n", stderr: "" }),
  });

  const resolved = await resolveNodeRuntime(ports);
  assert.equal(resolved.runtimeName, "bun");
  assert.equal(resolved.runtimePath, "/opt/homebrew/bin/bun");
  assert.equal(resolved.error, null);
});

test("adapter registry registers claude and exposes target descriptors for all four targets", () => {
  assert.equal(getAdapter("claude"), claudeAdapter);
  const descriptors = listTargetDescriptors();
  assert.deepEqual(
    descriptors.map((d) => ({ id: d.id, implemented: d.implemented })),
    [
      { id: "claude", implemented: true },
      { id: "antigravity", implemented: true },
      { id: "codex", implemented: true },
      { id: "pi", implemented: true },
    ]
  );
  assert.equal(descriptors.find((d) => d.id === "claude")?.implemented, true);
});

test("Target adapter seam invariant: all 4 adapters expose uniform contract, canReset rules, native option clamping, and unified CAS conflict handling", async (t) => {
  const adapters = listAdapters();
  assert.deepEqual(
    adapters.map((a) => a.id),
    ["claude", "antigravity", "codex", "pi"]
  );

  const requiredMethods = [
    "configPath",
    "specPath",
    "normalizeNativeOptions",
    "inspect",
    "planApply",
    "apply",
    "canReset",
    "planReset",
    "reset",
    "extractBackupFragment",
    "mergeBackupRestore",
    "validateRestoreDelete",
  ];

  for (const adapter of adapters) {
    for (const method of requiredMethods) {
      assert.equal(typeof adapter[method], "function", `${adapter.id} adapter missing ${method}()`);
    }
    assert.ok(adapter.resetAction === "reset" || adapter.resetAction === "delete");

    // Absent/error/default inspection -> canReset is always false
    assert.equal(adapter.canReset(null, true), false, `${adapter.id} null inspection must not be resettable`);
    assert.equal(
      adapter.canReset({ existed: true, adoptionState: "error" }, true),
      false,
      `${adapter.id} error inspection must not be resettable`
    );
    assert.equal(
      adapter.canReset({ existed: false, adoptionState: "default" }, true),
      false,
      `${adapter.id} absent inspection must not be resettable`
    );
  }

  // Claude & Antigravity native option clamping follows TARGET_OPTION_CONSTRAINTS and supports partial patches
  const claudeNorm = claudeAdapter.normalizeNativeOptions(
    { padding: 99, refreshInterval: -5 },
    { padding: 1, refreshInterval: 10, hideVimModeIndicator: true }
  );
  assert.deepEqual(claudeNorm, {
    padding: TARGET_OPTION_CONSTRAINTS.claude.padding.max,
    refreshInterval: TARGET_OPTION_CONSTRAINTS.claude.refreshInterval.min,
    hideVimModeIndicator: true,
  });

  // Unified CAS conflict behavior on apply() and reset() across all 4 Targets
  const ports = await createTempHostPorts(t);
  const spec = createDefaultSpec("2026-12-10T12:00:00.000Z");

  for (const adapter of adapters) {
    const plan = await adapter.planApply(ports, spec);
    assert.equal(plan.canConfirm, true, `${adapter.id} initial apply plan should be confirmable`);

    // Concurrent creation on disk before apply -> CAS_CONFLICT
    const cfgPath = adapter.configPath(ports);
    await fs.mkdir(path.dirname(cfgPath), { recursive: true });
    await fs.writeFile(cfgPath, '{"concurrent":true}\n', "utf8");
    await assert.rejects(
      () => adapter.apply(ports, spec, plan),
      (err) => err && err.code === "CAS_CONFLICT",
      `${adapter.id} apply must reject with CAS_CONFLICT on concurrent edit`
    );

    // Clean disk and apply properly
    await fs.rm(cfgPath, { force: true });
    const plan2 = await adapter.planApply(ports, spec);
    const applied = await adapter.apply(ports, spec, plan2);
    assert.equal(adapter.canReset(applied.inspection, true), true, `${adapter.id} should be resettable after apply`);
    if (adapter.id === "codex") {
      assert.equal(adapter.canReset(applied.inspection, false), false, "codex requires Original Backup for canReset");
    }

    // Concurrent edit before reset -> CAS_CONFLICT
    const resetPlan = await adapter.planReset(ports);
    assert.equal(resetPlan.canConfirm, true, `${adapter.id} resetPlan should be confirmable`);
    const beforeMut = await fs.readFile(cfgPath, "utf8");
    await fs.writeFile(cfgPath, `${beforeMut}\n# concurrent reset conflict\n`, "utf8");
    await assert.rejects(
      () => adapter.reset(ports, resetPlan),
      (err) => err && err.code === "CAS_CONFLICT",
      `${adapter.id} reset must reject with CAS_CONFLICT on concurrent edit`
    );
  }
});

test("Target adapter export surface invariant: adapters and registry expose only public seams", async () => {
  const [indexMod, claudeMod, agyMod, codexMod, piMod, sharedMod] = await Promise.all([
    import("../mods/status-bar-editor/core/adapters/index.js"),
    import("../mods/status-bar-editor/core/adapters/claude.js"),
    import("../mods/status-bar-editor/core/adapters/antigravity.js"),
    import("../mods/status-bar-editor/core/adapters/codex.js"),
    import("../mods/status-bar-editor/core/adapters/pi.js"),
    import("../mods/status-bar-editor/core/adapters/shared.js"),
  ]);

  assert.deepEqual(Object.keys(indexMod).sort(), [
    "getAdapter",
    "listAdapters",
    "listTargetDescriptors",
  ]);
  assert.deepEqual(Object.keys(claudeMod).sort(), ["claudeAdapter"]);
  assert.deepEqual(Object.keys(agyMod).sort(), ["antigravityAdapter"]);
  assert.deepEqual(Object.keys(codexMod).sort(), ["codexAdapter"]);
  assert.deepEqual(Object.keys(piMod).sort(), ["piAdapter"]);
  assert.deepEqual(Object.keys(sharedMod).sort(), [
    "MANAGED_RUNNER_NEEDLE",
    "applyTargetPlan",
    "assertCasMatches",
    "buildManagedRunnerCommand",
    "computeUnifiedDiffLines",
    "createJsonManagedRunnerAdapter",
    "messageError",
    "writeTargetConfigAtomic",
  ]);
});
