import test from "node:test";
import assert from "node:assert/strict";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { runRealTestForTarget } from "../mods/status-bar-editor/core/real-test.js";
import { createDefaultSpec } from "../mods/status-bar-editor/core/schema.js";
import { mergeMachineList } from "../mods/status-bar-editor/core/machines.js";

test("runRealTestForTarget records capturedColumns for Claude, Antigravity, Pi, Codex, and error fallbacks", async (t) => {
  const ports = await createTempHostPorts(t);
  const spec = createDefaultSpec();

  const claudeRes = await runRealTestForTarget({
    ports,
    spec,
    targetId: "claude",
    previewScenarioId: "working",
    previewColumns: 96,
  });
  assert.equal(claudeRes.ok, true, claudeRes.error || claudeRes.stderr);
  assert.equal(claudeRes.capturedColumns, 96);

  const agyRes = await runRealTestForTarget({
    ports,
    spec,
    targetId: "antigravity",
    previewScenarioId: "working",
    previewColumns: 84,
  });
  assert.equal(agyRes.ok, true, agyRes.error || agyRes.stderr);
  assert.equal(agyRes.capturedColumns, 84);

  const piRes = await runRealTestForTarget({
    ports,
    spec,
    targetId: "pi",
    previewScenarioId: "working",
    previewColumns: 78,
  });
  assert.equal(piRes.ok, true, piRes.error || piRes.stderr);
  assert.equal(piRes.capturedColumns, 78);

  const codexRes = await runRealTestForTarget({
    ports,
    spec,
    targetId: "codex",
    previewScenarioId: "working",
    previewColumns: 110,
  });
  assert.equal(codexRes.ok, false);
  assert.equal(codexRes.capturedColumns, 110);

  // Missing runtime fallback preserves capturedColumns
  const noRuntimePorts = await createTempHostPorts(t, {
    execOverride: async () => ({ code: 1, stdout: "", stderr: "" }),
  });
  const missingRtRes = await runRealTestForTarget({
    ports: noRuntimePorts,
    spec,
    targetId: "claude",
    previewScenarioId: "working",
    previewColumns: 64,
  });
  assert.equal(missingRtRes.ok, false);
  assert.equal(missingRtRes.capturedColumns, 64);

  // Thrown exec error fallback preserves capturedColumns (both Managed Runner and Pi)
  const throwingPorts = await createTempHostPorts(t, {
    execOverride: async (cmd, args) => {
      if (cmd === "sh" && String(args?.[1] || "").includes("__SBE_RT__")) {
        return { code: 0, stdout: "__SBE_RT__node|/usr/bin/node\n", stderr: "" };
      }
      throw new Error("simulated exec failure");
    },
  });
  const runnerErrRes = await runRealTestForTarget({
    ports: throwingPorts,
    spec,
    targetId: "claude",
    previewScenarioId: "working",
    previewColumns: 72,
  });
  assert.equal(runnerErrRes.ok, false);
  assert.equal(runnerErrRes.capturedColumns, 72);

  const piErrRes = await runRealTestForTarget({
    ports: throwingPorts,
    spec,
    targetId: "pi",
    previewScenarioId: "working",
    previewColumns: 74,
  });
  assert.equal(piErrRes.ok, false);
  assert.equal(piErrRes.capturedColumns, 74);
});

test("WorkbenchController tracks width staleness across setPreviewColumns and clears it after re-running Real Test", async (t) => {
  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  assert.equal(ctrl.previewColumns, 120);
  assert.equal(ctrl.isRealTestStaleForWidth(), false);

  const res120 = await ctrl.runRealTest("claude");
  assert.equal(res120.ok, true, res120.error || res120.stderr);
  assert.equal(res120.capturedColumns, 120);
  assert.equal(ctrl.realTestViewMode, "live");
  assert.equal(ctrl.isRealTestStaleForWidth(), false);

  // Resizing preview columns marks previous Live output stale without discarding it
  ctrl.setPreviewColumns(80);
  assert.equal(ctrl.previewColumns, 80);
  assert.equal(ctrl.isRealTestStaleForWidth(), true);

  // Returning to captured width clears staleness immediately
  ctrl.setPreviewColumns(120);
  assert.equal(ctrl.isRealTestStaleForWidth(), false);

  // Resizing again to 80 and re-running Real Test clears staleness and updates capturedColumns
  ctrl.setPreviewColumns(80);
  assert.equal(ctrl.isRealTestStaleForWidth(), true);

  const observedRunningStates = [];
  ctrl.onChange = () => {
    if (ctrl.realTestResult?.running) {
      observedRunningStates.push({
        running: ctrl.realTestResult.running,
        replacing: ctrl.realTestResult.replacing,
        spansLen: ctrl.realTestResult.spans.length,
        stale: ctrl.isRealTestStaleForWidth(),
      });
    }
  };

  const res80 = await ctrl.runRealTest("claude");
  assert.equal(res80.ok, true, res80.error || res80.stderr);
  assert.equal(res80.capturedColumns, 80);
  assert.equal(ctrl.isRealTestStaleForWidth(), false);
  assert.equal(ctrl.realTestViewMode, "live");

  // During re-run, running placeholder had empty spans (no clipped stale flash) and replacing: true
  assert.ok(observedRunningStates.length >= 1);
  assert.equal(observedRunningStates[0].running, true);
  assert.equal(observedRunningStates[0].replacing, true);
  assert.equal(observedRunningStates[0].spansLen, 0);
  assert.equal(observedRunningStates[0].stale, false);
});

test("WorkbenchController _realTestSeq guard drops stale slow runRealTest after newer runRealTest or setPreviewScenario", async (t) => {
  const pendingRuns = [];
  const waiters = [];
  const notifyWaiters = () => {
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      if (pendingRuns.length >= waiters[i].count) {
        const w = waiters.splice(i, 1)[0];
        w.resolve();
      }
    }
  };
  const waitForRuns = (count) => {
    if (pendingRuns.length >= count) return Promise.resolve();
    return new Promise((resolve) => waiters.push({ count, resolve }));
  };

  const ports = await createTempHostPorts(t, {
    execOverride: async (cmd, args) => {
      if (cmd === "sh" && String(args?.[1] || "").includes("__SBE_RT__")) {
        return { code: 0, stdout: `__SBE_RT__node|${process.execPath}\n`, stderr: "" };
      }
      const cols = args?.[7] || "120";
      return new Promise((resolve) => {
        pendingRuns.push({
          cols: Number(cols),
          resolve: (stdout) => resolve({ code: 0, stdout, stderr: "" }),
        });
        notifyWaiters();
      });
    },
  });

  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  // Launch first run at 120 cols (will stay slow)
  ctrl.setPreviewColumns(120);
  const slowRun = ctrl.runRealTest("claude");
  await waitForRuns(1);
  assert.equal(pendingRuns.length, 1);

  // Launch second run at 80 cols before the first resolves
  ctrl.setPreviewColumns(80);
  const fastRun = ctrl.runRealTest("claude");
  await waitForRuns(2);
  assert.equal(pendingRuns.length, 2);

  // Second run finishes first with 80-col output
  pendingRuns[1].resolve("FAST-80-COLS");
  await fastRun;
  assert.equal(ctrl.realTestResult.ok, true);
  assert.equal(ctrl.realTestResult.stdout, "FAST-80-COLS");
  assert.equal(ctrl.realTestResult.capturedColumns, 80);

  // Now the first run finally resolves — MUST be ignored and must NOT overwrite the second
  pendingRuns[0].resolve("SLOW-120-COLS");
  await slowRun;
  assert.equal(ctrl.realTestResult.stdout, "FAST-80-COLS");
  assert.equal(ctrl.realTestResult.capturedColumns, 80);

  // Launch third run and switch preview scenario before it resolves
  const cancelledRun = ctrl.runRealTest("claude");
  await waitForRuns(3);
  assert.equal(pendingRuns.length, 3);

  ctrl.setPreviewScenario("context_critical");
  assert.equal(ctrl.realTestResult, null);
  assert.equal(ctrl.realTestViewMode, "sim");

  pendingRuns[2].resolve("STALE-SCENARIO-OUTPUT");
  await cancelledRun;
  assert.equal(ctrl.realTestResult, null);
  assert.equal(ctrl.realTestViewMode, "sim");
});

test("WorkbenchController isActiveMachineLocal distinguishes local vs remote machines and switchMachine invalidates in-flight Real Test", async (t) => {
  let resolveSlowLocalRun = null;
  let notifyStarted = null;
  const startedPromise = new Promise((resolve) => {
    notifyStarted = resolve;
  });

  const localPorts = await createTempHostPorts(t, {
    execOverride: async (cmd, args) => {
      if (cmd === "sh" && String(args?.[1] || "").includes("__SBE_RT__")) {
        return { code: 0, stdout: `__SBE_RT__node|${process.execPath}\n`, stderr: "" };
      }
      return new Promise((resolve) => {
        resolveSlowLocalRun = (stdout) => resolve({ code: 0, stdout, stderr: "" });
        notifyStarted?.();
      });
    },
  });
  const remotePorts = await createTempHostPorts(t);
  remotePorts.machine = "devbox";
  remotePorts.isRemote = true;

  const ctrl = new WorkbenchController({
    ports: localPorts,
    localStoragePorts: localPorts,
    createTargetPorts: async (machineId) => (machineId ? remotePorts : localPorts),
    listMachines: async () =>
      mergeMachineList([{ name: "devbox", label: "Dev Box", layout: "ready" }], []),
  });

  await ctrl.hydrate();
  assert.equal(ctrl.isActiveMachineLocal(), true);

  // Start a slow local Real Test, then switch to remote machine before it finishes
  const inFlightLocal = ctrl.runRealTest("claude");
  await startedPromise;
  assert.equal(typeof resolveSlowLocalRun, "function");

  const switchRes = await ctrl.switchMachine("devbox");
  assert.equal(switchRes.ok, true);
  assert.equal(ctrl.isActiveMachineLocal(), false);

  // Resolving the old local run must not populate remote host's realTestResult
  resolveSlowLocalRun("OLD-LOCAL-OUTPUT");
  await inFlightLocal;
  assert.equal(ctrl.realTestResult, null);

  // Switching back to local (null) restores isActiveMachineLocal() === true
  const backRes = await ctrl.switchMachine(null);
  assert.equal(backRes.ok, true);
  assert.equal(ctrl.isActiveMachineLocal(), true);
});
