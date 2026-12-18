import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import {
  CODEX_DEFAULT_ITEMS,
  CODEX_ITEM_ALIASES,
  CODEX_ITEM_CATEGORIES,
  CODEX_STATUS_LINE_ITEMS,
  getCodexItemDefinition,
  getCodexItemsByCategory,
  mapSegmentToCodexId,
  mapSharedProfileToCodex,
  normalizeCodexItemList,
  renderCodexPreview,
  resolveCodexItemId,
} from "../mods/status-bar-editor/core/codex-items.js";
import * as capabilities from "../mods/status-bar-editor/core/capabilities.js";
import { SEGMENT_CATALOG } from "../mods/status-bar-editor/core/capabilities.js";
import {
  PRESETS,
  createDefaultSpec,
  createPresetProfile,
  createSegment,
} from "../mods/status-bar-editor/core/schema.js";
import { parseTuiStatusLine, patchTuiStatusLine } from "../mods/status-bar-editor/core/toml-patch.js";
import { codexAdapter } from "../mods/status-bar-editor/core/adapters/codex.js";
import { getAdapter, listTargetDescriptors } from "../mods/status-bar-editor/core/adapters/index.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { getMockPayloadForTarget } from "../mods/status-bar-editor/core/mocks.js";
import { displayWidth, normalizeClaudePayload, rowPlainText } from "../mods/status-bar-editor/core/renderer.js";
import { createTranslator } from "../mods/status-bar-editor/core/i18n.js";

const en = createTranslator("en").msg;

const EXPECTED_33_CANONICAL_IDS = [
  "model",
  "model-with-reasoning",
  "reasoning",
  "current-dir",
  "project-name",
  "hostname",
  "git-branch",
  "pull-request-number",
  "branch-changes",
  "run-state",
  "permissions",
  "approval-mode",
  "context-remaining",
  "context-used",
  "five-hour-limit",
  "weekly-limit",
  "codex-version",
  "context-window-size",
  "used-tokens",
  "total-input-tokens",
  "total-output-tokens",
  "thread-credits",
  "estimated-thread-cost",
  "thread-id",
  "fast-mode",
  "daybreak",
  "raw-output",
  "thread-name",
  "thread-title",
  "workspace-headline",
  "task-progress",
  "profile",
  "provider",
];

const EXPECTED_ALIASES = {
  "model-name": "model",
  project: "project-name",
  "project-root": "project-name",
  status: "run-state",
  approval: "approval-mode",
  "context-usage": "context-used",
  "session-id": "thread-id",
  "model-provider": "provider",
};

test("codex-items declares all 33 canonical StatusLineItem IDs, categories, descriptions, default order, and all legacy aliases", () => {
  assert.equal(CODEX_STATUS_LINE_ITEMS.length, 33);
  assert.equal("CODEX_STATUS_LINE_ITEMS" in capabilities, false);
  assert.equal("CODEX_ITEM_ALIASES" in capabilities, false);

  const declaredIds = CODEX_STATUS_LINE_ITEMS.map((item) => item.id);
  assert.deepEqual([...declaredIds].sort(), [...EXPECTED_33_CANONICAL_IDS].sort());

  for (const id of EXPECTED_33_CANONICAL_IDS) {
    const def = getCodexItemDefinition(id);
    assert.ok(def, `missing Codex item definition: ${id}`);
    assert.ok(CODEX_ITEM_CATEGORIES.includes(def.category), `invalid category for ${id}: ${def.category}`);
    assert.ok(def.label && def.label.length > 0, `empty label for ${id}`);
    assert.ok(def.description && def.description.length > 0, `empty description for ${id}`);
    assert.equal(resolveCodexItemId(id), id);
  }

  // Category grouping accounts for all 33 items with no omissions or duplicates
  const grouped = getCodexItemsByCategory();
  assert.equal(grouped.length, CODEX_ITEM_CATEGORIES.length);
  assert.equal(
    grouped.reduce((sum, g) => sum + g.items.length, 0),
    33
  );

  // Every legacy alias maps to its exact canonical ID
  for (const [alias, canonical] of Object.entries(EXPECTED_ALIASES)) {
    assert.equal(CODEX_ITEM_ALIASES[alias], canonical);
    assert.equal(resolveCodexItemId(alias), canonical);
  }

  // Deduplication + alias normalization preserves first-seen order
  const normalized = normalizeCodexItemList([
    "model-name",
    "project-root",
    "project",
    "status",
    "approval",
    "context-usage",
    "session-id",
    "model-provider",
    "model", // duplicate after model-name -> model
    "unknown-future-item",
  ]);
  assert.deepEqual(normalized.items, [
    "model",
    "project-name",
    "run-state",
    "approval-mode",
    "context-used",
    "thread-id",
    "provider",
  ]);
  assert.equal(normalized.normalizedAliases.length, 8);
  assert.deepEqual(normalized.unknownItems, ["unknown-future-item"]);

  // Default order derives directly from capabilities single owner and stays frozen
  assert.equal(CODEX_DEFAULT_ITEMS, capabilities.getTargetOptionConstraint("codex", "items").default);
  assert.equal(Object.isFrozen(CODEX_DEFAULT_ITEMS), true);
  assert.deepEqual(CODEX_DEFAULT_ITEMS, ["model-with-reasoning", "current-dir", "thread-name"]);

  // All 33 canonical IDs round-trip cleanly through TOML patcher
  const toml = patchTuiStatusLine(null, { items: EXPECTED_33_CANONICAL_IDS, useColors: true });
  const parsed = parseTuiStatusLine(toml);
  assert.equal(parsed.error, null);
  assert.deepEqual(parsed.statusLine, EXPECTED_33_CANONICAL_IDS);
});

test("mapSharedProfileToCodex deterministically maps all 4 presets, deduplicates items, and reports skipped segments & visual options", () => {
  for (const preset of PRESETS) {
    const profile = createPresetProfile(preset.id);
    const resA = mapSharedProfileToCodex(profile);
    const resB = mapSharedProfileToCodex(profile);
    assert.deepEqual(resA, resB, `mapping for preset ${preset.id} must be deterministic`);

    // Every emitted item must be a valid canonical Codex ID with zero duplicates
    assert.equal(new Set(resA.items).size, resA.items.length);
    for (const id of resA.items) {
      assert.ok(getCodexItemDefinition(id), `preset ${preset.id} emitted invalid Codex ID: ${id}`);
    }
    assert.ok(resA.items.length > 0, `preset ${preset.id} should map at least one item`);
  }

  // Minimal preset has showEffort: false -> maps to "model" rather than "model-with-reasoning"
  const minimalMap = mapSharedProfileToCodex(createPresetProfile("minimal"));
  assert.equal(minimalMap.items[0], "model");
  assert.ok(minimalMap.items.includes("current-dir"));
  assert.ok(minimalMap.items.includes("git-branch"));
  assert.ok(minimalMap.items.includes("context-used"));
  assert.ok(minimalMap.items.includes("estimated-thread-cost"));

  // Telemetry Dense has 2 rows + unsupported segments (worktree, duration, vim_mode, prompt_cache)
  const denseMap = mapSharedProfileToCodex(createPresetProfile("telemetry_dense"));
  assert.equal(denseMap.items[0], "model-with-reasoning");
  assert.ok(denseMap.items.includes("fast-mode"));
  assert.ok(denseMap.items.includes("pull-request-number"));
  assert.ok(denseMap.items.includes("five-hour-limit"));
  assert.ok(denseMap.items.includes("weekly-limit"));
  assert.ok(denseMap.items.includes("thread-name"));
  assert.ok(denseMap.items.includes("codex-version"));
  const skippedTypes = denseMap.skippedSegments.map((s) => s.segmentType);
  assert.ok(skippedTypes.includes("worktree"));
  assert.ok(skippedTypes.includes("duration"));
  assert.ok(skippedTypes.includes("vim_mode"));
  assert.ok(skippedTypes.includes("prompt_cache"));
  assert.ok(denseMap.skippedVisualOptions.some((m) => /multi-row/i.test(en(m))));

  // Context bar with mode="remaining" maps to context-remaining; duplicate segments deduplicate
  const customProfile = createPresetProfile("minimal");
  customProfile.rows[0].right = [
    createSegment("context_bar", { options: { mode: "remaining" } }),
    createSegment("context_bar", { options: { mode: "remaining" } }),
    createSegment("clock"),
    createSegment("text", { enabled: false }),
  ];
  const customMap = mapSharedProfileToCodex(customProfile);
  assert.equal(customMap.items.filter((x) => x === "context-remaining").length, 1);
  assert.ok(customMap.skippedSegments.some((s) => s.segmentType === "clock"));
  // Disabled segments are ignored cleanly, not mapped
  assert.ok(!customMap.skippedSegments.some((s) => s.segmentType === "text"));
});

test("renderCodexPreview formats all 33 canonical items into a single-row Codex footer honoring useColors and width budget", () => {
  const state = normalizeClaudePayload(getMockPayloadForTarget("claude", "worktree_pr"));

  for (const id of EXPECTED_33_CANONICAL_IDS) {
    const colored = renderCodexPreview({ items: [id], useColors: true }, state, { columns: 120, scenarioId: "worktree_pr" });
    assert.equal(colored.length, 1);
    assert.ok(rowPlainText(colored[0]).trim().length > 0, `expected non-empty preview text for ${id}`);

    const mono = renderCodexPreview({ items: [id], useColors: false }, state, { columns: 120, scenarioId: "worktree_pr" });
    assert.equal(mono.length, 1);
    assert.equal(mono[0].every((sp) => sp.fg === null), true, `monochrome preview for ${id} should not set fg color`);
  }

  // Colored preview uses ANSI tokens and truncates strictly to columns budget
  const multi = renderCodexPreview(
    { items: ["model-with-reasoning", "current-dir", "git-branch", "context-remaining", "five-hour-limit", "weekly-limit"], useColors: true },
    state,
    { columns: 50, scenarioId: "working" }
  );
  assert.equal(multi.length, 1);
  assert.ok(multi[0].some((sp) => sp.fg && sp.fg.startsWith("ansi")));
  assert.ok(displayWidth(rowPlainText(multi[0])) <= 50);
});

test("codex adapter inspects aliases & status_line_provider, applies without Node/Bun, enforces CAS, and resets cleanly", async (t) => {
  // Simulate host with NO node/bun installed — Codex apply must still succeed!
  const ports = await createTempHostPorts(t, {
    execOverride: async () => ({ code: 1, stdout: "", stderr: "command not found" }),
  });

  assert.equal(getAdapter("codex"), codexAdapter);
  const desc = listTargetDescriptors().find((d) => d.id === "codex");
  assert.equal(desc?.implemented, true);

  const cfgPath = codexAdapter.configPath(ports);

  // Absent config.toml -> default
  const emptyInspect = await codexAdapter.inspect(ports);
  assert.equal(emptyInspect.adoptionState, "default");
  assert.equal(emptyInspect.existed, false);

  // Write existing config.toml with legacy aliases, comments, sibling tables, and status_line_provider
  await fs.mkdir(path.dirname(cfgPath), { recursive: true });
  const initialToml = [
    '# User global Codex config',
    'model = "gpt-5.4"',
    '',
    '[tui]',
    '# Custom TUI note',
    'status_line = [',
    '  "model-name", # legacy alias',
    '  "project-root",',
    '  "status",',
    '  "approval",',
    '  "context-usage",',
    '  "session-id",',
    '  "model-provider",',
    ']',
    'status_line_use_colors = false',
    'status_line_provider = { server = "corp-bar", tool = "footer" } # keep intact',
    '',
    '[mcp_servers.corp-bar]',
    'command = "corp-bar-mcp"',
    '',
  ].join("\n");
  await fs.writeFile(cfgPath, initialToml, "utf8");

  const inspected = await codexAdapter.inspect(ports);
  assert.equal(inspected.adoptionState, "managed");
  assert.equal(inspected.useColors, false);
  assert.equal(inspected.hasStatusLineProvider, true);
  assert.ok(inspected.providerNotice && /status_line_provider/i.test(en(inspected.providerNotice)));
  assert.deepEqual(inspected.items, [
    "model",
    "project-name",
    "run-state",
    "approval-mode",
    "context-used",
    "thread-id",
    "provider",
  ]);
  assert.equal(inspected.normalizedAliases.length, 7);

  // Plan Apply (must NOT require node/bun!)
  const spec = createDefaultSpec("2026-12-10T12:00:00.000Z");
  spec.targets.codex = {
    useColors: true,
    items: ["model-with-reasoning", "current-dir", "git-branch", "context-remaining"],
  };

  const plan = await codexAdapter.planApply(ports, spec);
  assert.equal(plan.canConfirm, true);
  assert.equal(plan.errors.length, 0);
  assert.equal(plan.runtimePath, null);
  assert.ok(plan.warnings.some((w) => /status_line_provider/i.test(en(w))));
  assert.ok(plan.diffLines.some((l) => l.kind === "add" && l.text.includes("model-with-reasoning")));
  assert.ok(plan.nextRawText.includes('status_line_provider = { server = "corp-bar", tool = "footer" } # keep intact'));
  assert.ok(plan.nextRawText.includes("# User global Codex config"));
  assert.ok(plan.nextRawText.includes('[mcp_servers.corp-bar]\ncommand = "corp-bar-mcp"'));

  // Concurrent edit triggers CAS_CONFLICT without clobbering disk
  const concurrentToml = `${initialToml}# concurrent edit\n`;
  await fs.writeFile(cfgPath, concurrentToml, "utf8");
  await assert.rejects(
    () => codexAdapter.apply(ports, spec, plan),
    (err) => err && err.code === "CAS_CONFLICT"
  );
  assert.ok((await fs.readFile(cfgPath, "utf8")).includes("# concurrent edit"));

  // Re-plan and Apply cleanly with beforeWriteHook seam
  let hookCalled = false;
  const plan2 = await codexAdapter.planApply(ports, spec);
  const applied = await codexAdapter.apply(ports, spec, plan2, {
    beforeWriteHook: async ({ target }) => {
      hookCalled = target === "codex";
    },
  });
  assert.equal(hookCalled, true);
  assert.equal(applied.inspection.adoptionState, "managed");
  assert.deepEqual(applied.inspection.items, spec.targets.codex.items);
  assert.equal(applied.inspection.useColors, true);

  const writtenToml = await fs.readFile(cfgPath, "utf8");
  assert.ok(writtenToml.includes("# concurrent edit"));
  assert.ok(writtenToml.includes("# Custom TUI note"));
  assert.ok(writtenToml.includes('status_line_provider = { server = "corp-bar", tool = "footer" } # keep intact'));

  // Idempotent second Apply produces zero changes
  const plan3 = await codexAdapter.planApply(ports, spec);
  assert.equal(plan3.nextRawText, writtenToml);

  // Reset removes only status_line & status_line_use_colors, preserving provider & comments
  const resetPlan = await codexAdapter.planReset(ports);
  assert.equal(resetPlan.canConfirm, true);
  const resetRes = await codexAdapter.reset(ports, resetPlan);
  assert.equal(resetRes.inspection.hasStatusLineKey, false);
  assert.equal(resetRes.inspection.hasUseColorsKey, false);
  assert.equal(resetRes.inspection.hasStatusLineProvider, true);
  const afterReset = await fs.readFile(cfgPath, "utf8");
  assert.ok(afterReset.includes('status_line_provider = { server = "corp-bar", tool = "footer" } # keep intact'));
  assert.ok(afterReset.includes("# Custom TUI note"));
});

test("WorkbenchController auto-imports Codex config.toml, supports Codex workbench mutations + Sync from Shared + Apply without Node", async (t) => {
  const ports = await createTempHostPorts(t, {
    execOverride: async () => ({ code: 1, stdout: "", stderr: "" }),
  });

  const codexCfg = path.join(ports.home(), ".codex", "config.toml");
  await fs.mkdir(path.dirname(codexCfg), { recursive: true });
  await fs.writeFile(
    codexCfg,
    [
      '# Preserve me',
      '[tui]',
      'status_line = ["model-name", "current-dir", "context-usage"]',
      'status_line_use_colors = false',
      '',
    ].join("\n"),
    "utf8"
  );

  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  // Imported canonicalized items from ~/.codex/config.toml cleanly without marking dirty
  assert.equal(ctrl.isDirty(), false);
  assert.deepEqual(ctrl.spec.targets.codex.items, ["model", "current-dir", "context-used"]);
  assert.equal(ctrl.spec.targets.codex.useColors, false);

  // Switch to Codex tab -> preview projection switches to single-row Codex footer
  ctrl.setActiveTab("codex");
  const prevMono = ctrl.getPreviewProjection();
  assert.equal(prevMono.targetId, "codex");
  assert.equal(prevMono.rows.length, 1);
  assert.equal(prevMono.useColors, false);

  // Toggle colors on, add git-branch, reorder up
  ctrl.setCodexUseColors(true);
  ctrl.toggleCodexItem("git-branch");
  assert.deepEqual(ctrl.spec.targets.codex.items, ["model", "current-dir", "context-used", "git-branch"]);
  ctrl.moveCodexItem("git-branch", -1);
  assert.deepEqual(ctrl.spec.targets.codex.items, ["model", "current-dir", "git-branch", "context-used"]);
  assert.equal(ctrl.isDirty(), true);

  // Sync from Shared projects Shared Profile (Telemetry Dense) into Codex items with report
  ctrl.loadPreset("telemetry_dense");
  const syncReport = ctrl.syncSharedToCodex();
  assert.ok(syncReport.items.includes("model-with-reasoning"));
  assert.ok(syncReport.skippedSegments.length > 0);
  assert.deepEqual(ctrl.spec.targets.codex.items, syncReport.items);
  assert.equal(ctrl.lastCodexSyncReport, syncReport);

  // Apply to active target (Codex) succeeds even without Node/Bun
  const modal = await ctrl.openApplyModal();
  assert.equal(modal.targetId, "codex");
  assert.equal(modal.plan.canConfirm, true);

  const outcome = await ctrl.confirmApply();
  assert.equal(outcome.ok, true);
  assert.equal(ctrl.isDirty(), false);

  const diskToml = await fs.readFile(codexCfg, "utf8");
  assert.ok(diskToml.includes("# Preserve me"));
  const parsedDisk = parseTuiStatusLine(diskToml);
  assert.deepEqual(parsedDisk.statusLine, syncReport.items);
  assert.equal(parsedDisk.useColors, true);

  // Fresh controller hydrating from disk restores saved spec.json verbatim
  const ctrl2 = new WorkbenchController({ ports });
  await ctrl2.hydrate();
  assert.deepEqual(ctrl2.spec.targets.codex.items, syncReport.items);
  assert.equal(ctrl2.spec.targets.codex.useColors, true);
});

test("SEGMENT_CATALOG <-> codex-items mapping parity holds across all 27 segments without circular imports", async () => {
  const canonicalIds = new Set(CODEX_STATUS_LINE_ITEMS.map((item) => item.id));

  for (const def of SEGMENT_CATALOG) {
    const defaultSeg = createSegment(def.type);
    const mapped = mapSegmentToCodexId(defaultSeg);

    if (def.targets.codex === null) {
      assert.equal(mapped, null, `${def.type} has targets.codex=null so mapSegmentToCodexId must return null`);
    } else {
      assert.ok(
        canonicalIds.has(def.targets.codex),
        `${def.type} declares unknown Codex ID: ${def.targets.codex}`
      );
      assert.equal(
        mapped,
        def.targets.codex,
        `${def.type} default segment must map directly from SEGMENT_CATALOG.targets.codex`
      );
    }

    if (Array.isArray(def.codexByOption)) {
      for (const rule of def.codexByOption) {
        assert.ok(
          canonicalIds.has(rule.codexId),
          `${def.type} codexByOption declares unknown Codex ID: ${rule.codexId}`
        );
        const variantSeg = createSegment(def.type, { options: { [rule.option]: rule.equals } });
        assert.equal(
          mapSegmentToCodexId(variantSeg),
          rule.codexId,
          `${def.type} with ${rule.option}=${String(rule.equals)} must map to ${rule.codexId}`
        );
      }
    }
  }

  // Verify codex-items.js -> capabilities.js is strictly one-way (no cycle)
  const capSrc = await fs.readFile(new URL("../mods/status-bar-editor/core/capabilities.js", import.meta.url), "utf8");
  assert.equal(/codex-items\.js/.test(capSrc), false);
});
