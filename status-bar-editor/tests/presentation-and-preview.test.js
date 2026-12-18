import { test } from "node:test";
import assert from "node:assert/strict";
import { LOCALE_CATALOGS, SUPPORTED_LOCALES, createTranslator } from "../mods/status-bar-editor/core/i18n.js";
import {
  ADOPTION_STATES,
  adoptionStateDescription,
  adoptionStateLabel,
  adoptionStateTone,
  formatMachineLoginCommand,
  machineStateLabel,
  machineStateTone,
  splitDividerGlyph,
  splitDividerLabel,
  splitDividerSummary,
} from "../mods/status-bar-editor/core/ui-text.js";
import {
  APPLY_FILE_ACTIONS,
  createApplyTransaction,
  describeApplyTransaction,
} from "../mods/status-bar-editor/core/apply-transaction.js";
import { TARGET_DEFINITIONS } from "../mods/status-bar-editor/core/capabilities.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { buildTargetPreviewProjection } from "../mods/status-bar-editor/core/mocks.js";
import {
  computeSimVsLiveComparison,
  describePreviewChrome,
  projectPreviewStage,
} from "../mods/status-bar-editor/core/preview-projection.js";
import { projectSettingsEntryState } from "../mods/status-bar-editor/core/settings-entry.js";
import { SPLIT_DIVIDERS, createDefaultSpec } from "../mods/status-bar-editor/core/schema.js";
import { createTempHostPorts } from "./helpers/temp-host-ports.js";

const enTr = createTranslator("en");
const jaTr = createTranslator("ja");
const zhTr = createTranslator("zh-CN");
const deTr = createTranslator("de");

test("Adoption State presentation: tones, labels, and descriptions in English and non-English locales", () => {
  const expectedTones = {
    default: "neutral",
    managed: "ok",
    external: "warn",
    conflict: "warn",
    error: "error",
  };

  for (const state of ADOPTION_STATES) {
    assert.equal(adoptionStateTone(state), expectedTones[state], `tone for ${state}`);
    assert.equal(adoptionStateLabel(enTr, state), enTr(`adoption.state.${state}`));
    assert.equal(adoptionStateLabel(jaTr, state), jaTr(`adoption.state.${state}`));
    assert.notEqual(adoptionStateLabel(jaTr, state), adoptionStateLabel(enTr, state));

    const enDesc = adoptionStateDescription(enTr, state, "Claude Code");
    const zhDesc = adoptionStateDescription(zhTr, state, "Claude Code");
    assert.equal(enDesc, enTr(`adoption.describe.${state}`, { target: "Claude Code" }));
    assert.equal(zhDesc, zhTr(`adoption.describe.${state}`, { target: "Claude Code" }));
    assert.ok(zhDesc.includes("Claude Code"));
    assert.notEqual(zhDesc, enDesc);
  }

  // Unknown state falls back to default safely and empty targetLabel falls back to common.target
  assert.equal(adoptionStateTone("unknown_state"), "neutral");
  assert.equal(adoptionStateLabel(enTr, "unknown_state"), enTr("adoption.state.default"));
  assert.equal(
    adoptionStateDescription(zhTr, "managed", ""),
    zhTr("adoption.describe.managed", { target: zhTr("common.target") })
  );
});

test("Host state presentation: shared tones and labels match Settings Entry projection across all host states", () => {
  const cases = [
    { isLocal: true, status: "ready", expectedTone: "muted", key: "machine.state.local" },
    { isLocal: false, status: "connected", expectedTone: "ok", key: "machine.state.connected" },
    { isLocal: false, status: "ready", expectedTone: "ok", key: "machine.state.connected" },
    { isLocal: false, status: "loading", expectedTone: "warn", key: "machine.state.connecting" },
    { isLocal: false, status: "needs_login", expectedTone: "warn", key: "machine.state.needsLogin" },
    { isLocal: false, status: "unreachable", expectedTone: "error", key: "machine.state.unreachable" },
    { isLocal: false, status: "offline", expectedTone: "error", key: "machine.state.unreachable" },
  ];

  for (const { isLocal, status, expectedTone, key } of cases) {
    assert.equal(machineStateTone(status, isLocal), expectedTone, `tone for local=${isLocal} status=${status}`);
    assert.equal(machineStateLabel(enTr, status, isLocal), enTr(key));
    assert.equal(machineStateLabel(deTr, status, isLocal), deTr(key));
    assert.notEqual(machineStateLabel(zhTr, status, isLocal), machineStateLabel(enTr, status, isLocal));

    const projected = projectSettingsEntryState({
      hydrated: true,
      hydrating: false,
      machines: isLocal
        ? [{ id: null, isLocal: true, label: "This computer", state: "connected" }]
        : [
            { id: null, isLocal: true, label: "This computer", state: "connected" },
            { id: "devbox", isLocal: false, label: "devbox", state: status },
          ],
      activeMachine: isLocal ? null : "devbox",
      machineStatus: status,
    });
    assert.equal(
      projected.host.tone,
      machineStateTone(projected.host.status, projected.host.isLocal),
      `Settings Entry host.tone must match machineStateTone for local=${isLocal} status=${status}`
    );
  }
});

test("Split Divider presentation: glyphs, localized labels, and custom char summary", () => {
  assert.equal(splitDividerGlyph("space"), "␣");
  assert.equal(splitDividerGlyph("rule"), "─");
  assert.equal(splitDividerGlyph("dotted"), "·");
  assert.equal(splitDividerGlyph("dashed"), "┄");
  assert.equal(splitDividerGlyph("bar"), "│");
  assert.equal(splitDividerGlyph("custom", "═·extra"), "═·");
  assert.equal(splitDividerGlyph("custom", ""), "─");

  for (const style of SPLIT_DIVIDERS) {
    const enLabel = splitDividerLabel(enTr, style);
    const jaLabel = splitDividerLabel(jaTr, style);
    assert.ok(enLabel.length > 0);
    assert.ok(jaLabel.length > 0);
    assert.notEqual(jaLabel, enLabel, `${style} label should localize in ja`);
  }

  assert.equal(splitDividerSummary(enTr, "rule"), enTr("divider.rule", { glyph: "─" }));
  assert.equal(splitDividerSummary(enTr, "custom", "═"), enTr("divider.customWithGlyph", { glyph: "═" }));
  assert.equal(splitDividerSummary(jaTr, "custom", "═·abc"), jaTr("divider.customWithGlyph", { glyph: "═·" }));
});

test("formatMachineLoginCommand shell-escapes host names with spaces, quotes, and special characters", () => {
  assert.equal(formatMachineLoginCommand("devbox-01.internal_a"), "hc machine login devbox-01.internal_a");
  assert.equal(formatMachineLoginCommand("my dev box"), "hc machine login 'my dev box'");
  assert.equal(formatMachineLoginCommand("alice's-mac"), "hc machine login 'alice'\\''s-mac'");
  assert.equal(formatMachineLoginCommand("host;rm -rf /"), "hc machine login 'host;rm -rf /'");
  assert.equal(formatMachineLoginCommand(""), "hc machine login remote");
  assert.equal(formatMachineLoginCommand(null), "hc machine login remote");
});

test("describeApplyTransaction projects localized file-action badges (including create) and Target picker Adoption States across all 8 locales", () => {
  assert.ok(APPLY_FILE_ACTIONS.includes("create"), "APPLY_FILE_ACTIONS must include create");

  const homeDir = "/Users/dev";
  const tx = createApplyTransaction({
    mode: "apply",
    targetId: null,
    selectedTargets: ["claude", "pi"],
    plan: {
      targetLabel: "2 Targets",
      configPath: "2 target(s)",
      summaryCount: 2,
      canConfirm: true,
      warnings: [],
      errors: [],
      files: APPLY_FILE_ACTIONS.map((action, idx) => ({
        role: idx === 0 ? "target-config" : "extra",
        path: `/Users/dev/.config/file-${idx}.json`,
        action,
      })),
      diffLines: [],
    },
  });

  const inspections = {
    claude: { adoptionState: "managed" },
    antigravity: { adoptionState: "external" },
    codex: { adoptionState: "default" },
    pi: { adoptionState: "conflict" },
  };

  for (const { code } of SUPPORTED_LOCALES) {
    const tr = createTranslator(code);
    const vm = describeApplyTransaction(tx, {
      homeDir,
      descriptors: TARGET_DEFINITIONS,
      inspections,
      tr,
    });

    assert.equal(vm.files.length, APPLY_FILE_ACTIONS.length);
    for (let i = 0; i < APPLY_FILE_ACTIONS.length; i += 1) {
      const action = APPLY_FILE_ACTIONS[i];
      const f = vm.files[i];
      assert.equal(f.action, action);
      assert.equal(f.actionLabel, tr(`apply.action.${action}`).toUpperCase(), `${code} action ${action}`);
      assert.equal(f.displayPath, `~/.config/file-${i}.json`);
      const expectedTone =
        action === "delete" || action === "reset"
          ? "error"
          : action === "patch" || action === "restore"
            ? "warn"
            : "ok";
      assert.equal(f.actionTone, expectedTone, `tone for ${action}`);
    }

    // Non-English locales must translate "create" instead of leaking raw "CREATE"
    const createFile = vm.files.find((f) => f.action === "create");
    if (code === "en") {
      assert.equal(createFile.actionLabel, "CREATE");
    } else {
      assert.notEqual(createFile.actionLabel, "CREATE", `${code} must localize apply.action.create`);
      assert.equal(createFile.actionLabel, LOCALE_CATALOGS[code]["apply.action.create"].toUpperCase());
    }

    // Target picker items must carry localized Adoption State labels and tones
    assert.equal(vm.targetPickerItems.length, TARGET_DEFINITIONS.length);
    const byId = Object.fromEntries(vm.targetPickerItems.map((item) => [item.id, item]));
    assert.equal(byId.claude.selected, true);
    assert.equal(byId.antigravity.selected, false);
    assert.equal(byId.pi.selected, true);
    for (const desc of TARGET_DEFINITIONS) {
      const state = inspections[desc.id]?.adoptionState || "default";
      const item = byId[desc.id];
      assert.equal(item.adoptionState, state);
      assert.equal(item.adoptionStateLabel, adoptionStateLabel(tr, state), `${code} target ${desc.id}`);
      assert.equal(item.adoptionStateTone, adoptionStateTone(state));
      if (code !== "en" && code !== "es" && state !== "error") {
        // es shares "error" with en; every non-English locale localizes other states
        assert.notEqual(item.adoptionStateLabel, state, `${code} must not leak raw state "${state}"`);
      }
    }
  }
});

test("WorkbenchController.getApplyModalDescriptor localizes fresh create action and Target picker states live", async (t) => {
  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  // On a fresh temp host, ~/.claude/settings.json does not exist -> adapter emits action: "create"
  await ctrl.openApplyModal("claude");
  const enVm = ctrl.getApplyModalDescriptor({ homeDir: ports.home(), tr: enTr });
  const zhVm = ctrl.getApplyModalDescriptor({ homeDir: ports.home(), tr: zhTr });

  const enCreate = enVm.files.find((f) => f.role === "target-config");
  const zhCreate = zhVm.files.find((f) => f.role === "target-config");
  assert.equal(enCreate.action, "create");
  assert.equal(enCreate.actionLabel, "CREATE");
  assert.equal(zhCreate.actionLabel, zhTr("apply.action.create").toUpperCase());
  assert.notEqual(zhCreate.actionLabel, "CREATE");

  assert.equal(zhVm.targetPickerItems.length, TARGET_DEFINITIONS.length);
  const zhClaudeItem = zhVm.targetPickerItems.find((item) => item.id === "claude");
  assert.equal(zhClaudeItem.adoptionState, "default");
  assert.equal(zhClaudeItem.adoptionStateLabel, zhTr("adoption.state.default"));
});

test("buildTargetPreviewProjection omits eager English chrome and describePreviewChrome localizes Tier 1 & Tier 2 once", () => {
  const spec = createDefaultSpec();
  const claudeProj = buildTargetPreviewProjection(spec, "claude", "working", { columns: 120 });
  assert.equal(Object.prototype.hasOwnProperty.call(claudeProj, "headerCaption"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(claudeProj, "liveHeaderCaption"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(claudeProj, "emptyMessage"), false);

  const enChrome = describePreviewChrome(claudeProj, enTr);
  const jaChrome = describePreviewChrome(claudeProj, jaTr);
  assert.ok(enChrome.headerCaption.includes("claude"));
  assert.ok(enChrome.liveHeaderCaption.includes("live stdout"));
  assert.notEqual(jaChrome.headerCaption, enChrome.headerCaption);
  assert.notEqual(jaChrome.liveHeaderCaption, enChrome.liveHeaderCaption);
  assert.notEqual(jaChrome.emptyMessage, enChrome.emptyMessage);

  spec.targets.codex.useColors = false;
  const codexProj = buildTargetPreviewProjection(spec, "codex", "working", { columns: 100 });
  assert.equal(Object.prototype.hasOwnProperty.call(codexProj, "headerCaption"), false);
  const frTr = createTranslator("fr");
  const enCodexChrome = describePreviewChrome(codexProj, enTr);
  const frCodexChrome = describePreviewChrome(codexProj, frTr);
  assert.equal(enCodexChrome.liveHeaderCaption, enCodexChrome.headerCaption);
  assert.ok(enCodexChrome.headerCaption.includes("mono"));
  assert.notEqual(frCodexChrome.headerCaption, enCodexChrome.headerCaption);
  assert.notEqual(frCodexChrome.emptyMessage, enCodexChrome.emptyMessage);
});

test("computeSimVsLiveComparison handles matching rows, line-count mismatches, text diffs, and staleWidth", () => {
  const simRows = [
    [{ text: "Opus 4.6 " }, { text: "| main   " }],
  ];
  const sameLiveRows = [
    [{ text: "Opus 4.6 | main" }],
  ];
  const match = computeSimVsLiveComparison(simRows, sameLiveRows);
  assert.equal(match.differs, false);
  assert.equal(match.staleWidth, false);
  assert.deepEqual(match.simLines, ["Opus 4.6 | main"]);
  assert.deepEqual(match.liveLines, ["Opus 4.6 | main"]);

  // Line-count difference (1 simulated vs 2 live)
  const twoLineLive = [
    [{ text: "Opus 4.6 | main" }],
    [{ text: "ctx 42%" }],
  ];
  const lineCountDiff = computeSimVsLiveComparison(simRows, twoLineLive);
  assert.equal(lineCountDiff.differs, true);
  assert.equal(lineCountDiff.simLines.length, 1);
  assert.equal(lineCountDiff.liveLines.length, 2);

  // Same line count, different text
  const textDiff = computeSimVsLiveComparison(simRows, [[{ text: "Sonnet 4.6 | main" }]]);
  assert.equal(textDiff.differs, true);

  // Stale width short-circuits comparison
  const stale = computeSimVsLiveComparison(simRows, twoLineLive, { staleWidth: true });
  assert.deepEqual(stale, { simLines: [], liveLines: [], differs: false, staleWidth: true });
});

test("projectPreviewStage enforces Simulated/Live/Resizing/Stale/Error precedence and localizes all captions", () => {
  const spec = createDefaultSpec();
  const claudeProj = buildTargetPreviewProjection(spec, "claude", "working", { columns: 120 });
  const matchingLiveSpans = claudeProj.rows;
  const differingLiveSpans = [[{ text: "diverged live line" }]];

  // 1. Simulated baseline (no realTest)
  const simOnly = projectPreviewStage({ projection: claudeProj, tr: enTr });
  assert.equal(simOnly.showLiveOutput, false);
  assert.equal(simOnly.activeMode, "sim");
  assert.equal(simOnly.displayRows, claudeProj.rows);
  assert.equal(simOnly.frameHeaderCaption, simOnly.headerCaption);
  assert.equal(simOnly.showRealTestStatus, false);
  assert.equal(simOnly.showReplacingRunning, false);
  assert.equal(simOnly.statusTone, null);
  assert.equal(simOnly.diagnostics, null);

  // 2. Live output active & matching
  const okRealTest = {
    running: false,
    ok: true,
    exitCode: 0,
    latencyMs: 24,
    runtimeName: "node",
    capturedColumns: 120,
    stderr: "",
    spans: matchingLiveSpans,
  };
  const live = projectPreviewStage({
    projection: claudeProj,
    realTest: okRealTest,
    realTestViewMode: "live",
    tr: enTr,
  });
  assert.equal(live.showLiveOutput, true);
  assert.equal(live.activeMode, "live");
  assert.equal(live.displayRows, okRealTest.spans);
  assert.equal(live.frameHeaderCaption, live.liveHeaderCaption);
  assert.equal(live.showRealTestStatus, true);
  assert.equal(live.showModeSwitch, true);
  assert.equal(live.showDetailsBtn, false);
  assert.equal(live.showResizingCue, false);
  assert.equal(live.showStaleBadge, false);
  assert.equal(live.statusTone, "ok");
  assert.equal(live.statusCaption, enTr("preview.status.live", { ms: 24, runtime: "node" }));

  // 3. Explicit Sim toggle while realTest is fresh
  const simToggle = projectPreviewStage({
    projection: claudeProj,
    realTest: okRealTest,
    realTestViewMode: "sim",
    tr: enTr,
  });
  assert.equal(simToggle.showLiveOutput, false);
  assert.equal(simToggle.activeMode, "sim");
  assert.equal(simToggle.displayRows, claudeProj.rows);
  assert.equal(simToggle.frameHeaderCaption, simToggle.headerCaption);
  assert.equal(simToggle.showModeSwitch, true);
  assert.equal(simToggle.statusTone, "ok");

  // 4. Resizing beats Stale and hides Live output
  const resizing = projectPreviewStage({
    projection: claudeProj,
    realTest: okRealTest,
    realTestViewMode: "live",
    isStaleWidth: true,
    previewColumns: 96,
    widthDragging: true,
    tr: zhTr,
  });
  assert.equal(resizing.showLiveOutput, false);
  assert.equal(resizing.showResizingCue, true);
  assert.equal(resizing.showStaleBadge, false);
  assert.equal(resizing.statusTone, "muted");
  assert.equal(resizing.statusCaption, zhTr("preview.status.resizing"));
  assert.equal(resizing.frameHeaderCaption, resizing.headerCaption);

  // 5. Stale width (not dragging) switches to Sim + Stale badge + warn tone
  const stale = projectPreviewStage({
    projection: claudeProj,
    realTest: okRealTest,
    realTestViewMode: "live",
    isStaleWidth: true,
    previewColumns: 96,
    widthDragging: false,
    tr: jaTr,
  });
  assert.equal(stale.showLiveOutput, false);
  assert.equal(stale.showStaleBadge, true);
  assert.equal(stale.showResizingCue, false);
  assert.equal(stale.statusTone, "warn");
  assert.equal(stale.statusCaption, jaTr("preview.status.stale", { from: 120, to: 96 }));
  assert.equal(stale.comparison.staleWidth, true);
  assert.equal(stale.diagnostics.comparisonTone, "warn");
  assert.equal(stale.diagnostics.comparisonTitle, jaTr("preview.compare.widthChanged"));

  // 6. Differing Live vs Sim output reveals Details button with warn diagnostics
  const diffLive = projectPreviewStage({
    projection: claudeProj,
    realTest: { ...okRealTest, spans: differingLiveSpans },
    realTestViewMode: "live",
    tr: deTr,
  });
  assert.equal(diffLive.showDetailsBtn, true);
  assert.equal(diffLive.comparison.differs, true);
  assert.equal(diffLive.diagnostics.comparisonTone, "warn");
  assert.equal(diffLive.diagnostics.comparisonTitle, deTr("preview.compare.differs"));

  // 7. Failed Real Test shows error tone, exit caption, and Details button
  const failed = projectPreviewStage({
    projection: claudeProj,
    realTest: {
      running: false,
      ok: false,
      exitCode: 2,
      runtimeName: "node",
      error: "boom",
      stderr: "stack trace",
      spans: [],
    },
    tr: jaTr,
  });
  assert.equal(failed.showLiveOutput, false);
  assert.equal(failed.showDetailsBtn, true);
  assert.equal(failed.showModeSwitch, false);
  assert.equal(failed.statusTone, "error");
  assert.equal(failed.statusCaption, jaTr("preview.status.exit", { code: 2 }));
  assert.equal(failed.diagnostics.hasError, true);
  assert.equal(failed.diagnostics.hasStderr, true);
  assert.equal(failed.diagnostics.exitCaption, jaTr("preview.realTest.exitFail", { code: 2, runtime: "node" }));

  // 8. Replacing running state shows running indicator and hides settled status
  const replacing = projectPreviewStage({
    projection: claudeProj,
    realTest: { running: true, replacing: true },
    tr: zhTr,
  });
  assert.equal(replacing.showReplacingRunning, true);
  assert.equal(replacing.showRealTestStatus, false);
  assert.equal(replacing.realTestButtonLabel, zhTr("preview.realTest.testing"));

  // 9. Tier 2 (Codex) suppresses Real Test UI even if a stale realTest object is passed
  const codexProj = buildTargetPreviewProjection(spec, "codex", "working", { columns: 120 });
  const codexStage = projectPreviewStage({
    projection: codexProj,
    realTest: okRealTest,
    realTestViewMode: "live",
    tr: enTr,
  });
  assert.equal(codexStage.supportsRealTest, false);
  assert.equal(codexStage.showLiveOutput, false);
  assert.equal(codexStage.showRealTestStatus, false);
  assert.equal(codexStage.showReplacingRunning, false);
});
