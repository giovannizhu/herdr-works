import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

import {
  createDefaultSpec,
  createPresetProfile,
  createSegment,
} from "../mods/status-bar-editor/core/schema.js";
import {
  getMockScenariosForTarget,
  getMockPiContext,
} from "../mods/status-bar-editor/core/mocks.js";
import {
  displayWidth,
  normalizePiState,
  renderStatusBar,
  rowPlainText,
  spansToAnsi,
  stripAnsi,
} from "../mods/status-bar-editor/core/renderer.js";
import {
  PI_MANAGED_MARKER,
  buildPiExtensionSource,
} from "../mods/status-bar-editor/core/pi-extension-bundle.js";
import { piAdapter } from "../mods/status-bar-editor/core/adapters/pi.js";
import { getAdapter, listTargetDescriptors } from "../mods/status-bar-editor/core/adapters/index.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import { createTranslator } from "../mods/status-bar-editor/core/i18n.js";

const en = createTranslator("en").msg;

test("Slice 1: Pi telemetry normalizer, mocks, extension_statuses rendering, and strict width fitting", () => {
  for (const scenario of getMockScenariosForTarget("pi")) {
    const mock = getMockPiContext(scenario.id);
    assert.ok(mock && mock.ctx && mock.footerData && mock.pi);
    const state = normalizePiState(mock.ctx, mock.footerData, mock.pi);
    assert.ok(state.modelDisplay.length > 0, `expected modelDisplay for ${scenario.id}`);
    assert.ok(state.cwd.length > 0, `expected cwd for ${scenario.id}`);
  }

  // Working scenario aggregates session usage totals, cache hit %, thinking level, branch, agent state, and extension statuses
  const working = getMockPiContext("working");
  const state = normalizePiState(working.ctx, working.footerData, working.pi);
  assert.equal(state.gitBranch, "feat/status-bar");
  assert.equal(state.gitDirty, false);
  assert.equal(state.agentState, "working");
  assert.equal(state.effort, "high");
  assert.ok(state.inputTokens > 0);
  assert.ok(state.outputTokens > 0);
  assert.ok(state.costUsd > 0);
  assert.ok(state.promptCacheHitPct > 0);
  assert.ok(state.contextUsedPct > 0);
  assert.ok(Array.isArray(state.extensionStatuses) && state.extensionStatuses.length >= 2);

  // Default Balanced profile on Pi surfaces extension statuses when showExtensionStatuses is true
  const spec = createDefaultSpec();
  const rowsWithExt = renderStatusBar(spec, state, {
    target: "pi",
    columns: 100,
    now: new Date("2026-12-10T14:30:00Z"),
  });
  assert.equal(rowsWithExt.length, 2, "expected trailing extension statuses line on default Shared Profile");
  assert.ok(rowPlainText(rowsWithExt[1]).includes("ts-ls ready"));

  // Disabling showExtensionStatuses suppresses the trailing extension status line
  spec.targets.pi.native.showExtensionStatuses = false;
  const rowsNoExt = renderStatusBar(spec, state, {
    target: "pi",
    columns: 100,
    now: new Date("2026-12-10T14:30:00Z"),
  });
  assert.equal(rowsNoExt.length, 1);

  // Explicit extension_statuses segment renders inline without duplicating a trailing row
  spec.targets.pi.native.showExtensionStatuses = true;
  spec.targets.pi.inheritShared = false;
  spec.targets.pi.override = {
    separator: "pipe",
    barStyle: "blocks",
    colorMode: "ansi",
    rows: [
      {
        id: "row-1",
        left: [
          createSegment("model", { id: "pi-m" }),
          createSegment("prompt_cache", { id: "pi-c" }),
        ],
        right: [
          createSegment("extension_statuses", { id: "pi-ext" }),
        ],
      },
    ],
  };
  const inlineRows = renderStatusBar(spec, state, {
    target: "pi",
    columns: 120,
    now: new Date("2026-12-10T14:30:00Z"),
  });
  assert.equal(inlineRows.length, 1);
  const inlineText = rowPlainText(inlineRows[0]);
  assert.ok(inlineText.includes("cache "), `expected prompt cache in "${inlineText}"`);
  assert.ok(inlineText.includes("ts-ls ready"), `expected inline extension statuses in "${inlineText}"`);

  // Narrow width fitting strictly obeys columns (including widths < 10)
  for (const w of [40, 20, 8]) {
    const narrow = renderStatusBar(spec, state, { target: "pi", columns: w });
    for (const row of narrow) {
      assert.ok(displayWidth(rowPlainText(row)) <= w, `row exceeded width ${w}: "${rowPlainText(row)}"`);
    }
  }
});

function createFakePiHarness(scenarioId = "working") {
  const mock = getMockPiContext(scenarioId);
  const events = new Map();
  const commands = new Map();
  let branchListeners = new Set();
  let currentBranch = mock.footerData.getGitBranch();
  let currentExtStatuses = new Map(mock.footerData.getExtensionStatuses());
  let renderRequests = 0;
  let activeFooter = null;
  const setFooterCalls = [];
  const notifications = [];

  const tui = {
    requestRender() {
      renderRequests += 1;
    },
  };
  const theme = {};
  const footerData = {
    getGitBranch: () => currentBranch,
    getExtensionStatuses: () => currentExtStatuses,
    onBranchChange: (cb) => {
      branchListeners.add(cb);
      return () => {
        branchListeners.delete(cb);
      };
    },
  };

  const ctx = {
    ...mock.ctx,
    ui: {
      setFooter(factory) {
        setFooterCalls.push(factory);
        if (activeFooter && typeof activeFooter.dispose === "function") {
          activeFooter.dispose();
        }
        activeFooter = typeof factory === "function" ? factory(tui, theme, footerData) : null;
      },
      notify(msg, level) {
        notifications.push({ msg, level });
      },
    },
  };

  const pi = {
    ...mock.pi,
    on(eventName, handler) {
      if (!events.has(eventName)) events.set(eventName, []);
      events.get(eventName).push(handler);
    },
    registerCommand(name, def) {
      commands.set(name, def);
    },
  };

  return {
    pi,
    ctx,
    tui,
    footerData,
    events,
    commands,
    setFooterCalls,
    notifications,
    getActiveFooter: () => activeFooter,
    getRenderRequests: () => renderRequests,
    getBranchListenerCount: () => branchListeners.size,
    emit(eventName, payload = {}) {
      for (const fn of events.get(eventName) || []) {
        fn(payload, ctx);
      }
    },
    setBranch(nextBranch) {
      currentBranch = nextBranch;
      for (const cb of Array.from(branchListeners)) cb();
    },
    setExtensionStatuses(entries) {
      currentExtStatuses = new Map(entries);
    },
  };
}

async function waitForCondition(predicate, timeoutMs = 2000, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return predicate();
}

test("Slice 2: generated Pi extension loads via dynamic import, renders multi-row ANSI, hot-reloads on spec.json change, toggles via /herdr-status, and cleans up watchers cleanly", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-pi-ext-test-"));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const specPath = path.join(dir, "spec.json");
  const extPath = path.join(dir, "herdr-status-bar.js");

  const spec = createDefaultSpec("2026-12-10T12:00:00.000Z");
  spec.shared = createPresetProfile("telemetry_dense");
  spec.shared.rows[1].right.push(createSegment("extension_statuses", { id: "pi-ext-1" }));
  await fs.writeFile(specPath, `${JSON.stringify(spec, null, 2)}\n`, "utf8");

  const source = buildPiExtensionSource({ specPath, liveWatch: true });
  assert.ok(source.startsWith(PI_MANAGED_MARKER), "expected managed marker header");

  // Verify zero external npm imports: every import specifier must use node: built-ins
  const importMatches = Array.from(source.matchAll(/import\s+[^;]*?\s+from\s+["']([^"']+)["']/g)).map((m) => m[1]);
  assert.ok(importMatches.length >= 2);
  for (const specifier of importMatches) {
    assert.ok(specifier.startsWith("node:"), `unexpected non-builtin import in Pi extension: ${specifier}`);
  }

  await fs.writeFile(extPath, source, "utf8");
  const mod = await import(`${pathToFileURL(extPath).href}?v=1`);
  assert.equal(typeof mod.default, "function");

  const harness = createFakePiHarness("working");
  mod.default(harness.pi);
  assert.ok(harness.events.has("session_start"));
  assert.ok(harness.events.has("session_shutdown"));
  assert.ok(harness.commands.has("herdr-status"));

  // Start session -> attaches footer & branch listener
  harness.emit("session_start");
  const footer = harness.getActiveFooter();
  assert.ok(footer && typeof footer.render === "function" && typeof footer.dispose === "function");
  assert.equal(harness.getBranchListenerCount(), 1);

  // Rendered lines must match isomorphic renderStatusBar + spansToAnsi and respect width
  const expectedRows = renderStatusBar(spec, normalizePiState(harness.ctx, harness.footerData, harness.pi), {
    target: "pi",
    columns: 100,
    padding: 0,
    showExtensionStatuses: true,
  });
  const expectedLines = expectedRows.map((row) => spansToAnsi([row], { hyperlinks: false }));
  const renderedLines = footer.render(100);
  assert.deepEqual(renderedLines, expectedLines);
  assert.ok(stripAnsi(renderedLines.join("\n")).includes("ts-ls ready"));

  // Narrow width truncation never exceeds width
  const narrowLines = footer.render(32);
  for (const line of narrowLines) {
    assert.ok(displayWidth(line) <= 32, `Pi footer exceeded width 32: "${stripAnsi(line)}"`);
  }

  // Branch change event triggers tui.requestRender() and reflects new branch
  const beforeBranchRenders = harness.getRenderRequests();
  harness.setBranch("feat/pi-hot-reload*");
  assert.equal(harness.getRenderRequests(), beforeBranchRenders + 1);
  assert.ok(stripAnsi(footer.render(120).join("\n")).includes("feat/pi-hot-reload*"));

  // Atomic rename update to spec.json triggers debounced tui.requestRender() and updates output live
  const beforeSpecRenders = harness.getRenderRequests();
  const updatedSpec = JSON.parse(JSON.stringify(spec));
  updatedSpec.shared.rows[0].left.unshift(
    createSegment("text", { id: "live-tag", options: { text: "HOTRELOAD" }, color: "ansi2", bold: true })
  );
  const tmpSpec = `${specPath}.tmp.${process.pid}`;
  await fs.writeFile(tmpSpec, `${JSON.stringify(updatedSpec, null, 2)}\n`, "utf8");
  await fs.rename(tmpSpec, specPath);

  const reloaded = await waitForCondition(() => harness.getRenderRequests() > beforeSpecRenders, 2000);
  assert.equal(reloaded, true, "expected spec.json atomic rename to trigger tui.requestRender()");
  assert.ok(
    stripAnsi(footer.render(120).join("\n")).includes("HOTRELOAD"),
    "expected hot-reloaded footer to include new HOTRELOAD segment"
  );

  // Malformed spec.json degrades gracefully without throwing
  const beforeBadRenders = harness.getRenderRequests();
  await fs.writeFile(specPath, "{ not valid json !!!", "utf8");
  await waitForCondition(() => harness.getRenderRequests() > beforeBadRenders, 2000);
  const fallbackLines = footer.render(48);
  assert.ok(Array.isArray(fallbackLines) && fallbackLines.length >= 1);
  for (const line of fallbackLines) {
    assert.ok(displayWidth(line) <= 48);
  }

  // Restore valid spec.json
  await fs.writeFile(specPath, `${JSON.stringify(updatedSpec, null, 2)}\n`, "utf8");
  await waitForCondition(() => stripAnsi(footer.render(120).join("\n")).includes("HOTRELOAD"), 2000);

  // /herdr-status toggles OFF -> calls setFooter(undefined) and releases listeners
  const toggleCmd = harness.commands.get("herdr-status");
  await toggleCmd.handler("", harness.ctx);
  assert.equal(harness.getActiveFooter(), null);
  assert.equal(harness.setFooterCalls[harness.setFooterCalls.length - 1], undefined);
  assert.equal(harness.getBranchListenerCount(), 0);

  // /herdr-status toggles back ON -> re-installs footer
  await toggleCmd.handler("", harness.ctx);
  assert.ok(harness.getActiveFooter());
  assert.equal(harness.getBranchListenerCount(), 1);

  // session_shutdown tears down watchers & branch listeners cleanly
  harness.emit("session_shutdown");
  assert.equal(harness.getBranchListenerCount(), 0);

  // Real child-process check: loading extension + session_start + dispose/session_shutdown exits cleanly (no leaked fs.watch handles)
  const childScript = `
    import ext from ${JSON.stringify(pathToFileURL(extPath).href)};
    let onStart = null;
    let onShutdown = null;
    let unsubCalled = false;
    const pi = {
      on(ev, fn) { if (ev === "session_start") onStart = fn; if (ev === "session_shutdown") onShutdown = fn; },
      registerCommand() {},
      getThinkingLevel: () => "high",
    };
    let active = null;
    const ctx = {
      hasUI: true,
      mode: "tui",
      isIdle: () => false,
      hasPendingMessages: () => false,
      cwd: "/Users/dev/my-app",
      model: { id: "claude-opus-4-6", name: "Opus 4.6", reasoning: true },
      getContextUsage: () => ({ percent: 42 }),
      sessionManager: { getEntries: () => [], getSessionName: () => "exit-check" },
      ui: {
        setFooter(factory) {
          active = factory(
            { requestRender() {} },
            {},
            {
              getGitBranch: () => "main",
              getExtensionStatuses: () => new Map(),
              onBranchChange: () => () => { unsubCalled = true; },
            }
          );
        },
      },
    };
    ext(pi);
    onStart({}, ctx);
    const lines = active.render(80);
    if (!Array.isArray(lines) || lines.length === 0) process.exit(2);
    onShutdown({}, ctx);
    if (!unsubCalled) process.exit(3);
  `;
  const childRes = spawnSync(process.execPath, ["--input-type=module", "-e", childScript], {
    encoding: "utf8",
    timeout: 3000,
  });
  assert.equal(childRes.status, 0, `expected Node child process to exit cleanly without hanging: ${childRes.stderr}`);
});

test("Slice 2b: generated Pi extension respects liveWatch: false and missing spec.json without throwing", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-pi-nowatch-test-"));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const specPath = path.join(dir, "missing-spec.json");
  const extPath = path.join(dir, "herdr-status-bar.js");
  await fs.writeFile(extPath, buildPiExtensionSource({ specPath, liveWatch: false }), "utf8");

  const mod = await import(`${pathToFileURL(extPath).href}?v=nowatch`);
  const harness = createFakePiHarness("idle");
  mod.default(harness.pi);
  harness.emit("session_start");

  const footer = harness.getActiveFooter();
  const lines = footer.render(60);
  assert.ok(Array.isArray(lines) && lines.length >= 1);
  for (const line of lines) {
    assert.ok(displayWidth(line) <= 60);
  }

  // Writing spec.json when liveWatch is false should NOT trigger tui.requestRender()
  const beforeRenders = harness.getRenderRequests();
  await fs.writeFile(specPath, JSON.stringify(createDefaultSpec()), "utf8");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(harness.getRenderRequests(), beforeRenders);

  footer.dispose();
  assert.equal(harness.getBranchListenerCount(), 0);
});

test("Slice 3: piAdapter inspects default/managed/external/conflict states across flat and nested extensions", async (t) => {
  const ports = await createTempHostPorts(t);
  const extDir = piAdapter.extensionsDir(ports);
  const cfgPath = piAdapter.configPath(ports);

  // Absent extensions dir -> default
  const d0 = await piAdapter.inspect(ports);
  assert.equal(d0.adoptionState, "default");
  assert.equal(d0.existed, false);
  assert.equal(d0.managedInstalled, false);
  assert.deepEqual(d0.competingExtensions, []);

  // Unrelated extensions and commented-out setFooter must NOT trigger conflict
  await fs.mkdir(path.join(extDir, "helper-pack"), { recursive: true });
  await fs.writeFile(path.join(extDir, "unrelated.js"), "export default function(pi) { /* ctx.ui.setFooter(fn) */ }\n", "utf8");
  await fs.writeFile(path.join(extDir, "notes.ts"), "// ctx.ui.setFooter(fn)\nexport default function() {}\n", "utf8");
  await fs.writeFile(path.join(extDir, "helper-pack", "index.ts"), "export default function(pi) { pi.on('session_start', () => {}); }\n", "utf8");

  const d1 = await piAdapter.inspect(ports);
  assert.equal(d1.adoptionState, "default");
  assert.deepEqual(d1.competingExtensions, []);

  // User-written herdr-status-bar.js without marker -> external
  await fs.writeFile(cfgPath, "export default function(pi) { /* custom user file */ }\n", "utf8");
  const ext = await piAdapter.inspect(ports);
  assert.equal(ext.adoptionState, "external");
  assert.equal(ext.managedInstalled, false);
  assert.equal(ext.externalOwnFile, true);

  // Managed herdr-status-bar.js with marker -> managed
  await fs.writeFile(cfgPath, buildPiExtensionSource({ specPath: piAdapter.specPath(ports) }), "utf8");
  const mng = await piAdapter.inspect(ports);
  assert.equal(mng.adoptionState, "managed");
  assert.equal(mng.managedInstalled, true);
  assert.equal(mng.externalOwnFile, false);
  assert.deepEqual(mng.competingExtensions, []);

  // Competing peer extensions calling setFooter( in *.ts, */index.js, */index.ts -> conflict with exact filenames
  await fs.mkdir(path.join(extDir, "fancy-bar"), { recursive: true });
  await fs.mkdir(path.join(extDir, "custom-ts"), { recursive: true });
  await fs.writeFile(path.join(extDir, "powerline-footer.ts"), "export default (pi) => pi.on('session_start', (_, ctx) => ctx.ui.setFooter(() => ({ render: () => [] })));\n", "utf8");
  await fs.writeFile(path.join(extDir, "fancy-bar", "index.js"), "export default function(pi) { pi.on('session_start', (_, ctx) => ctx.ui.setFooter(f)); }\n", "utf8");
  await fs.writeFile(path.join(extDir, "custom-ts", "index.ts"), "export default function(pi) { ctx.ui.setFooter(f); }\n", "utf8");

  const conflict = await piAdapter.inspect(ports);
  assert.equal(conflict.adoptionState, "conflict");
  assert.equal(conflict.managedInstalled, true);
  assert.deepEqual(conflict.competingExtensions, [
    "custom-ts/index.ts",
    "fancy-bar/index.js",
    "powerline-footer.ts",
  ]);
});

test("Slice 3b: piAdapter planApply, CAS apply with beforeWriteHook, and non-destructive reset", async (t) => {
  const ports = await createTempHostPorts(t);
  const extDir = piAdapter.extensionsDir(ports);
  const cfgPath = piAdapter.configPath(ports);

  await fs.mkdir(extDir, { recursive: true });
  const peerPath = path.join(extDir, "powerline-footer.ts");
  const unrelatedPath = path.join(extDir, "my-tools.js");
  await fs.writeFile(peerPath, "export default (pi) => ctx.ui.setFooter(fn);\n", "utf8");
  await fs.writeFile(unrelatedPath, "export default function(pi) {}\n", "utf8");

  const spec = createDefaultSpec("2026-12-10T12:00:00.000Z");
  const plan = await piAdapter.planApply(ports, spec);
  assert.equal(plan.canConfirm, true);
  assert.ok(plan.warnings.some((w) => en(w).includes("powerline-footer.ts")), "expected collision warning naming peer file");
  assert.ok(plan.files.some((f) => f.path === piAdapter.specPath(ports)));
  assert.ok(plan.files.some((f) => f.path === cfgPath && f.action === "create"));

  // Concurrent creation before confirm -> CAS_CONFLICT without clobbering disk
  await fs.writeFile(cfgPath, "// user raced creation\n", "utf8");
  await assert.rejects(
    () => piAdapter.apply(ports, spec, plan),
    (err) => err && err.code === "CAS_CONFLICT"
  );
  assert.equal(await fs.readFile(cfgPath, "utf8"), "// user raced creation\n");

  // Re-plan over user-written file -> warns about replacing external herdr-status-bar.js
  const plan2 = await piAdapter.planApply(ports, spec);
  assert.ok(plan2.warnings.some((w) => /user-written|managed marker/i.test(en(w))));

  // Apply with beforeWriteHook
  let hookCalled = null;
  const applied = await piAdapter.apply(ports, spec, plan2, {
    beforeWriteHook: async (info) => {
      hookCalled = info.target;
    },
  });
  assert.equal(hookCalled, "pi");
  assert.equal(applied.inspection.managedInstalled, true);
  assert.equal(applied.inspection.adoptionState, "conflict"); // peer still present
  const writtenExt = await fs.readFile(cfgPath, "utf8");
  assert.ok(writtenExt.startsWith(PI_MANAGED_MARKER));
  const savedSpec = JSON.parse(await fs.readFile(piAdapter.specPath(ports), "utf8"));
  assert.equal(savedSpec.version, 1);

  // Unrelated & peer extensions remain untouched
  assert.equal(await fs.readFile(unrelatedPath, "utf8"), "export default function(pi) {}\n");
  assert.equal(await fs.readFile(peerPath, "utf8"), "export default (pi) => ctx.ui.setFooter(fn);\n");

  // Reset removes ONLY managed herdr-status-bar.js, leaving peer & unrelated extensions intact
  const resetPlan = await piAdapter.planReset(ports);
  assert.equal(resetPlan.canConfirm, true);
  const resetRes = await piAdapter.reset(ports, resetPlan);
  assert.equal(resetRes.inspection.existed, false);
  assert.equal(resetRes.inspection.managedInstalled, false);
  assert.equal(await fs.readFile(unrelatedPath, "utf8"), "export default function(pi) {}\n");
  assert.equal(await fs.readFile(peerPath, "utf8"), "export default (pi) => ctx.ui.setFooter(fn);\n");

  // Reset refuses to delete a user-written herdr-status-bar.js without managed marker
  await fs.writeFile(cfgPath, "export default function(pi) { /* user owned */ }\n", "utf8");
  const unsafeResetPlan = await piAdapter.planReset(ports);
  assert.equal(unsafeResetPlan.canConfirm, false);
  assert.ok(unsafeResetPlan.errors.length > 0);
});

test("Slice 4: WorkbenchController end-to-end Pi inspection, override, native options, preview, Apply diff, Run Real Test, and Reset", async (t) => {
  assert.equal(getAdapter("pi"), piAdapter);
  const piDesc = listTargetDescriptors().find((d) => d.id === "pi");
  assert.equal(piDesc?.implemented, true);

  const ports = await createTempHostPorts(t);
  const extDir = piAdapter.extensionsDir(ports);
  const peerPath = path.join(extDir, "powerline.ts");
  await fs.mkdir(extDir, { recursive: true });
  await fs.writeFile(peerPath, "export default (pi) => pi.on('session_start', (_, ctx) => ctx.ui.setFooter(fn));\n", "utf8");

  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();
  assert.equal(ctrl.inspections.pi.adoptionState, "conflict");
  assert.deepEqual(ctrl.inspections.pi.competingExtensions, ["powerline.ts"]);

  // Switch to Pi tab -> preview uses Pi telemetry & simulated extension statuses
  ctrl.setActiveTab("pi");
  assert.equal(ctrl.getActiveTargetId(), "pi");
  ctrl.setPreviewScenario("working");
  ctrl.setPreviewColumns(100);
  const prevOn = ctrl.getPreviewProjection();
  assert.equal(prevOn.targetId, "pi");
  assert.ok(prevOn.rows.map(rowPlainText).join("\n").includes("ts-ls ready"));

  // Toggle showExtensionStatuses off -> simulated statuses disappear from preview
  ctrl.updateTargetNative("pi", { showExtensionStatuses: false });
  const prevOff = ctrl.getPreviewProjection();
  assert.equal(prevOff.rows.map(rowPlainText).join("\n").includes("ts-ls ready"), false);

  // Per-target Pi override + native options
  ctrl.setTargetInheritShared("pi", false);
  ctrl.updateTargetNative("pi", { showExtensionStatuses: true, liveWatch: false });
  ctrl.addSegment(0, "right", "extension_statuses");

  // Run Real Test for Pi executes generated extension in Node against active draft without touching ~/.pi/agent/extensions/
  const testRes = await ctrl.runRealTest("pi");
  assert.equal(testRes.ok, true, testRes.error || testRes.stderr);
  assert.equal(testRes.exitCode, 0);
  assert.ok(stripAnsi(testRes.stdout).includes("ts-ls ready"));
  assert.equal(await ports.readTextFile(piAdapter.configPath(ports)), null);

  // Open Apply modal (defaults to active target "pi") -> surfaces collision warning & diff
  const modal = await ctrl.openApplyModal();
  assert.equal(modal.targetId, "pi");
  assert.equal(modal.plan.canConfirm, true);
  assert.ok(modal.plan.warnings.some((w) => en(w).includes("powerline.ts")));

  // Confirm Apply -> deploys herdr-status-bar.js + spec.json without touching powerline.ts
  const outcome = await ctrl.confirmApply();
  assert.equal(outcome.ok, true, outcome.error);
  assert.equal(ctrl.isDirty(), false);
  assert.equal(ctrl.inspections.pi.managedInstalled, true);
  assert.equal(ctrl.inspections.pi.adoptionState, "conflict");
  assert.equal(await fs.readFile(peerPath, "utf8"), "export default (pi) => pi.on('session_start', (_, ctx) => ctx.ui.setFooter(fn));\n");

  // Removing competing extension + refreshTransitions to "managed"
  await fs.unlink(peerPath);
  await ctrl.refreshInspections();
  assert.equal(ctrl.inspections.pi.adoptionState, "managed");

  // Reset Pi removes managed extension cleanly via Reset transaction -> "default"
  const resetModal = await ctrl.openResetTargetModal("pi");
  assert.equal(resetModal.plan.canConfirm, true);
  const resetOutcome = await ctrl.confirmApply();
  assert.equal(resetOutcome.ok, true, resetOutcome.error);
  assert.equal(ctrl.inspections.pi.adoptionState, "default");
  assert.equal(await ports.readTextFile(piAdapter.configPath(ports)), null);

  // Fresh controller restores persisted Pi override & native options verbatim
  const ctrl2 = new WorkbenchController({ ports });
  await ctrl2.hydrate();
  assert.equal(ctrl2.spec.targets.pi.inheritShared, false);
  assert.equal(ctrl2.spec.targets.pi.native.liveWatch, false);
  assert.equal(ctrl2.spec.targets.pi.native.showExtensionStatuses, true);
});

test("Slice 4: Pi adapter seam methods (canReset, normalizeNativeOptions, validateRestoreDelete, mergeBackupRestore)", () => {
  assert.equal(piAdapter.resetAction, "delete");
  assert.deepEqual(piAdapter.normalizeNativeOptions({ liveWatch: false }), {
    showExtensionStatuses: true,
    liveWatch: false,
  });
  assert.deepEqual(
    piAdapter.normalizeNativeOptions({ showExtensionStatuses: false }, { showExtensionStatuses: true, liveWatch: false }),
    { showExtensionStatuses: false, liveWatch: false }
  );

  assert.equal(piAdapter.canReset({ existed: true, managedInstalled: true, adoptionState: "managed" }), true);
  assert.equal(piAdapter.canReset({ existed: true, managedInstalled: true, adoptionState: "conflict" }), true);
  assert.equal(piAdapter.canReset({ existed: true, managedInstalled: false, adoptionState: "external" }), false);

  const unsafeCheck = piAdapter.validateRestoreDelete("export default function userCustom() {}", "/home/u/.pi/agent/extensions/herdr-status-bar.js");
  assert.equal(unsafeCheck.ok, false);
  assert.match(en(unsafeCheck.error), /managed marker/i);

  const safeCheck = piAdapter.validateRestoreDelete(`// ${PI_MANAGED_MARKER}\nexport default () => {};`, "/home/u/.pi/agent/extensions/herdr-status-bar.js");
  assert.equal(safeCheck.ok, true);

  const mergedWrite = piAdapter.mergeBackupRestore(
    { existed: true, rawText: "// current", configPath: "/home/u/.pi/agent/extensions/herdr-status-bar.js" },
    { existed: true, content: "// backed-up custom ext\n" }
  );
  assert.equal(mergedWrite.action, "write");
  assert.equal(mergedWrite.nextRawText, "// backed-up custom ext\n");
});



