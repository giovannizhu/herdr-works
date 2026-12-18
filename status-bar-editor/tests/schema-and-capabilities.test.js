import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

import * as capabilities from "../mods/status-bar-editor/core/capabilities.js";
import {
  SEGMENT_CATEGORIES,
  SEGMENT_CATALOG,
  SEGMENT_TEXT_OPTION_SPECS,
  TARGET_DEFINITIONS,
  TARGET_OPTION_CONSTRAINTS,
  THRESHOLD_CONSTRAINTS,
  clampIntConstraint,
  getSegmentDefinition,
  getSegmentOptionConstraint,
  getSegmentOptionSchemas,
  getSegmentsByCategory,
  getTargetOptionConstraint,
  isSegmentSupported,
  normalizeSegmentOptions,
  normalizeTargetNative,
  stepIntConstraint,
} from "../mods/status-bar-editor/core/capabilities.js";
import {
  SPEC_VERSION,
  PRESETS,
  SEPARATOR_STYLES,
  BAR_STYLES,
  COLOR_MODES,
  createDefaultSpec,
  createPresetProfile,
  createSegment,
  normalizeSpec,
  resolveEffectiveProfile,
  cloneSpec,
} from "../mods/status-bar-editor/core/schema.js";
import { displayWidth, formatSegment, stripAnsi } from "../mods/status-bar-editor/core/renderer.js";
import { getAdapter, listAdapters } from "../mods/status-bar-editor/core/adapters/index.js";
import { LOCALE_CATALOGS } from "../mods/status-bar-editor/core/i18n.js";

test("capabilities catalog includes all 27 spec segments with valid categories and target flags", () => {
  const expectedTypes = [
    "model", "effort", "fast_mode",
    "cwd", "git_branch", "worktree", "pr",
    "context_bar", "tokens", "cost", "lines_changed", "duration",
    "rate_limit_5h", "rate_limit_7d", "quota", "prompt_cache",
    "agent_state", "cycle_mode", "subagents", "tasks_artifacts",
    "sandbox", "vim_mode", "session_name", "extension_statuses", "version",
    "clock", "text",
  ];

  assert.equal(SEGMENT_CATALOG.length, expectedTypes.length);
  for (const type of expectedTypes) {
    const def = getSegmentDefinition(type);
    assert.ok(def, `missing segment definition: ${type}`);
    assert.ok(SEGMENT_CATEGORIES.includes(def.category), `invalid category for ${type}: ${def.category}`);
    assert.equal(typeof def.label, "string");
    assert.ok(def.label.length > 0);
    assert.equal(typeof def.targets.claude, "boolean");
    assert.equal(typeof def.targets.antigravity, "boolean");
    assert.equal(typeof def.targets.pi, "boolean");
  }

  // Spot-check asymmetric capabilities from spec.md §3
  assert.equal(isSegmentSupported("worktree", "claude"), true);
  assert.equal(isSegmentSupported("worktree", "antigravity"), false);
  assert.equal(isSegmentSupported("quota", "claude"), false);
  assert.equal(isSegmentSupported("quota", "antigravity"), true);
  assert.equal(isSegmentSupported("extension_statuses", "pi"), true);
  assert.equal(isSegmentSupported("extension_statuses", "claude"), false);
  assert.equal(isSegmentSupported("model", "shared"), true);

  const grouped = getSegmentsByCategory();
  assert.equal(grouped.length, SEGMENT_CATEGORIES.length);
  assert.equal(
    grouped.reduce((sum, group) => sum + group.segments.length, 0),
    SEGMENT_CATALOG.length
  );

  assert.deepEqual(
    TARGET_DEFINITIONS.map((t) => t.id),
    ["claude", "antigravity", "codex", "pi"]
  );
});

test("schema creates canonical v1 spec and 4 immutable presets referencing valid catalog segments", () => {
  const spec = createDefaultSpec("2026-12-10T00:00:00.000Z");
  assert.equal(spec.version, SPEC_VERSION);
  assert.equal(spec.updatedAt, "2026-12-10T00:00:00.000Z");
  assert.ok(SEPARATOR_STYLES.includes(spec.shared.separator));
  assert.ok(BAR_STYLES.includes(spec.shared.barStyle));
  assert.ok(COLOR_MODES.includes(spec.shared.colorMode));
  assert.ok(spec.shared.rows.length >= 1 && spec.shared.rows.length <= 3);

  assert.equal(spec.targets.claude.inheritShared, true);
  assert.equal(spec.targets.claude.override, null);
  assert.deepEqual(spec.targets.claude.native, {
    padding: 0,
    refreshInterval: 0,
    hideVimModeIndicator: false,
  });

  assert.deepEqual(
    PRESETS.map((p) => p.id),
    ["minimal", "balanced", "powerline", "telemetry_dense"]
  );

  for (const preset of PRESETS) {
    const profileA = createPresetProfile(preset.id);
    const profileB = createPresetProfile(preset.id);
    assert.ok(profileA.rows.length >= 1 && profileA.rows.length <= 3);
    for (const row of profileA.rows) {
      for (const seg of [...row.left, ...row.right]) {
        assert.ok(getSegmentDefinition(seg.type), `preset ${preset.id} references unknown segment ${seg.type}`);
      }
    }
    // Mutating returned profile does not mutate read-only preset
    profileA.rows[0].left.push(createSegment("text"));
    assert.notEqual(profileA.rows[0].left.length, profileB.rows[0].left.length);
  }
});

test("normalizeSpec preserves valid values, clamps rows 1..3, and resolves Shared vs Target override", () => {
  const normalizedEmpty = normalizeSpec(null);
  assert.equal(normalizedEmpty.version, 1);
  assert.equal(normalizedEmpty.shared.rows.length, 1);

  const custom = createDefaultSpec();
  custom.targets.claude.native = { padding: 2, refreshInterval: 5, hideVimModeIndicator: true };
  custom.targets.claude.inheritShared = false;
  custom.targets.claude.override = createPresetProfile("minimal");
  custom.shared.rows.push(
    { id: "row-2", left: [], right: [] },
    { id: "row-3", left: [], right: [] },
    { id: "row-4", left: [], right: [] }
  );

  const normalized = normalizeSpec(custom);
  assert.equal(normalized.shared.rows.length, 3);
  assert.deepEqual(normalized.targets.claude.native, {
    padding: 2,
    refreshInterval: 5,
    hideVimModeIndicator: true,
  });

  const sharedResolved = resolveEffectiveProfile(normalized, "shared");
  assert.equal(sharedResolved.rows.length, 3);

  const claudeOverride = resolveEffectiveProfile(normalized, "claude");
  assert.equal(claudeOverride.rows.length, 1);

  const cloned = cloneSpec(normalized);
  cloned.targets.claude.inheritShared = true;
  assert.equal(resolveEffectiveProfile(cloned, "claude").rows.length, 3);
});

test("capabilities.js has no circular dependency on codex-items.js", async () => {
  const exportedKeys = Object.keys(capabilities);
  assert.deepEqual(
    exportedKeys.filter((k) => /codex/i.test(k)),
    [],
    "capabilities.js must not re-export Codex symbols"
  );
  const capUrl = new URL("../mods/status-bar-editor/core/capabilities.js", import.meta.url);
  const src = await fs.readFile(capUrl, "utf8");
  assert.equal(
    /from\s+["'][^"']*codex-items\.js["']/.test(src),
    false,
    "capabilities.js must never import or re-export from codex-items.js"
  );
});

test("single-owner option constraints stay consistent across capabilities, schema normalization, steppers, and renderer bounds", () => {
  const validKinds = new Set(["bool", "int", "enum", "text"]);
  const observedKinds = new Set();
  const expectedTextSpecs = [];

  // Every Segment in SEGMENT_CATALOG declares complete option schemas without duplicated formatModes arrays
  for (const def of SEGMENT_CATALOG) {
    assert.equal("formatOptionKey" in def, false, `${def.type} must not duplicate formatOptionKey`);
    assert.equal("formatModes" in def, false, `${def.type} must not duplicate formatModes`);

    const schemas = getSegmentOptionSchemas(def.type);
    const defaultKeys = Object.keys(def.defaultOptions || {});
    const constraintKeys = Object.keys(def.optionConstraints || {});
    assert.deepEqual(
      constraintKeys,
      defaultKeys,
      `${def.type} defaultOptions and optionConstraints must declare identical keys`
    );
    assert.deepEqual(
      schemas.map((s) => s.key),
      constraintKeys,
      `${def.type} getSegmentOptionSchemas order must match optionConstraints`
    );

    for (const schema of schemas) {
      const optKey = schema.key;
      const constraint = getSegmentOptionConstraint(def.type, optKey);
      assert.ok(constraint, `${def.type}.${optKey} missing constraint`);
      assert.ok(validKinds.has(constraint.kind), `${def.type}.${optKey} invalid kind: ${constraint.kind}`);
      observedKinds.add(constraint.kind);
      assert.equal(def.defaultOptions[optKey], constraint.default, `${def.type}.${optKey} default mismatch`);
      assert.ok(
        typeof constraint.labelKey === "string" && constraint.labelKey in LOCALE_CATALOGS.en,
        `${def.type}.${optKey} missing valid i18n labelKey: ${constraint.labelKey}`
      );

      if (constraint.kind === "int") {
        assert.ok(constraint.min <= constraint.default && constraint.default <= constraint.max, `${def.type}.${optKey}`);
        assert.ok(constraint.step >= 1, `${def.type}.${optKey} step`);

        const below = createSegment(def.type, { options: { [optKey]: constraint.min - 99 } });
        const above = createSegment(def.type, { options: { [optKey]: constraint.max + 99 } });
        assert.equal(below.options[optKey], constraint.min, `createSegment must clamp ${def.type}.${optKey} min`);
        assert.equal(above.options[optKey], constraint.max, `createSegment must clamp ${def.type}.${optKey} max`);

        // Steppers reach exact min and max without stalling early
        assert.equal(stepIntConstraint(constraint.min, -1, constraint), constraint.min);
        assert.equal(stepIntConstraint(constraint.max, 1, constraint), constraint.max);
        assert.equal(
          stepIntConstraint(constraint.max - constraint.step, 1, constraint),
          constraint.max
        );
      } else if (constraint.kind === "enum") {
        assert.ok(constraint.choices.includes(constraint.default), `${def.type}.${optKey} default`);
        const invalid = createSegment(def.type, { options: { [optKey]: "__invalid__" } });
        assert.equal(invalid.options[optKey], constraint.default, `createSegment must reset invalid ${def.type}.${optKey}`);
        for (const choice of constraint.choices) {
          const valid = createSegment(def.type, { options: { [optKey]: choice } });
          assert.equal(valid.options[optKey], choice);
        }
      } else if (constraint.kind === "bool") {
        assert.equal(typeof constraint.default, "boolean", `${def.type}.${optKey} bool default`);
        assert.equal(
          normalizeSegmentOptions(def.type, { [optKey]: undefined })[optKey],
          constraint.default,
          `${def.type}.${optKey} undefined must fall back to default`
        );
        assert.equal(normalizeSegmentOptions(def.type, { [optKey]: 0 })[optKey], false);
        assert.equal(normalizeSegmentOptions(def.type, { [optKey]: 1 })[optKey], true);
      } else if (constraint.kind === "text") {
        assert.equal(typeof constraint.default, "string", `${def.type}.${optKey} text default`);
        assert.ok(typeof constraint.inputKey === "string" && constraint.inputKey.length > 0);
        assert.ok(
          typeof constraint.placeholderKey === "string" && constraint.placeholderKey in LOCALE_CATALOGS.en,
          `${def.type}.${optKey} missing valid placeholderKey: ${constraint.placeholderKey}`
        );
        assert.equal(
          normalizeSegmentOptions(def.type, { [optKey]: undefined })[optKey],
          constraint.default,
          `${def.type}.${optKey} undefined must fall back to default`
        );
        assert.equal(
          normalizeSegmentOptions(def.type, { [optKey]: "" })[optKey],
          "",
          `${def.type}.${optKey} explicit empty string must be preserved`
        );
        assert.equal(normalizeSegmentOptions(def.type, { [optKey]: 42 })[optKey], "42");
        expectedTextSpecs.push({
          segmentType: def.type,
          optionKey: optKey,
          inputKey: constraint.inputKey,
          labelKey: constraint.labelKey,
          placeholderKey: constraint.placeholderKey,
          default: constraint.default,
        });
      }
    }
  }

  // Every option kind (bool, int, enum, text) must be exercised by SEGMENT_CATALOG
  assert.deepEqual([...observedKinds].sort(), ["bool", "enum", "int", "text"]);
  assert.deepEqual(SEGMENT_TEXT_OPTION_SPECS, expectedTextSpecs);
  assert.deepEqual(getSegmentOptionSchemas("unknown_segment_type"), []);

  // Target native option constraints drive normalizeSpec & stepper bounds identically
  const claudePad = getTargetOptionConstraint("claude", "padding");
  const claudeRefresh = getTargetOptionConstraint("claude", "refreshInterval");
  const agyPad = getTargetOptionConstraint("antigravity", "padding");
  const agyUsage = getTargetOptionConstraint("antigravity", "usageIndicators");
  assert.deepEqual(
    {
      claudePadMax: claudePad.max,
      claudeRefreshMax: claudeRefresh.max,
      agyPadMax: agyPad.max,
      agyUsageChoices: agyUsage.choices,
      thresholdWarnMin: THRESHOLD_CONSTRAINTS.warn.min,
      thresholdCritMax: THRESHOLD_CONSTRAINTS.crit.max,
    },
    {
      claudePadMax: 16,
      claudeRefreshMax: 3600,
      agyPadMax: 16,
      agyUsageChoices: ["context", "quota", "reset"],
      thresholdWarnMin: 0,
      thresholdCritMax: 100,
    }
  );

  // Steppers can step past the old stale UI caps (8, 60) up to canonical schema bounds (16, 3600)
  assert.equal(stepIntConstraint(8, 1, claudePad), 9);
  assert.equal(stepIntConstraint(claudePad.max, 1, claudePad), claudePad.max);
  assert.equal(stepIntConstraint(60, 1, claudeRefresh), 61);
  assert.equal(stepIntConstraint(claudeRefresh.max, 1, claudeRefresh), claudeRefresh.max);
  assert.equal(stepIntConstraint(8, 1, agyPad), 9);
  assert.equal(clampIntConstraint(0, getSegmentOptionConstraint("cost", "decimals")), 0);

  const extremeSpec = normalizeSpec({
    shared: {
      ...createPresetProfile("balanced"),
      rows: [
        {
          id: "r1",
          left: [
            { type: "context_bar", options: { width: 999, mode: "bogus" } },
            { type: "cost", options: { decimals: -5 } },
            { type: "session_name", options: { maxLength: 999 } },
          ],
          right: [],
        },
      ],
    },
    targets: {
      claude: { native: { padding: 99, refreshInterval: 99999 } },
      antigravity: { native: { padding: -4, usageIndicators: ["quota", "bogus", "quota"] } },
    },
  });
  assert.equal(extremeSpec.targets.claude.native.padding, claudePad.max);
  assert.equal(extremeSpec.targets.claude.native.refreshInterval, claudeRefresh.max);
  assert.equal(extremeSpec.targets.antigravity.native.padding, agyPad.min);
  assert.deepEqual(extremeSpec.targets.antigravity.native.usageIndicators, ["quota"]);
  assert.equal(extremeSpec.shared.rows[0].left[0].options.width, getSegmentOptionConstraint("context_bar", "width").max);
  assert.equal(extremeSpec.shared.rows[0].left[0].options.mode, "used");
  assert.equal(extremeSpec.shared.rows[0].left[1].options.decimals, getSegmentOptionConstraint("cost", "decimals").min);
  assert.equal(extremeSpec.shared.rows[0].left[2].options.maxLength, getSegmentOptionConstraint("session_name", "maxLength").max);

  // Renderer behavioral parity with exported Segment constraints (context_bar.width, cost.decimals, session_name.maxLength)
  const widthBounds = getSegmentOptionConstraint("context_bar", "width");
  const profile = { barStyle: "blocks", colorMode: "ansi", separator: "pipe" };
  const barAtMin = formatSegment(
    createSegment("context_bar", { options: { width: widthBounds.min, showPercent: false } }),
    { contextUsedPct: 50 },
    profile
  );
  const barAtMax = formatSegment(
    createSegment("context_bar", { options: { width: widthBounds.max, showPercent: false } }),
    { contextUsedPct: 50 },
    profile
  );
  assert.equal(displayWidth(stripAnsi(barAtMin.text)), widthBounds.min);
  assert.equal(displayWidth(stripAnsi(barAtMax.text)), widthBounds.max);

  const decBounds = getSegmentOptionConstraint("cost", "decimals");
  const costMin = formatSegment(createSegment("cost", { options: { decimals: decBounds.min } }), { costUsd: 1.23456 }, profile);
  const costMax = formatSegment(createSegment("cost", { options: { decimals: decBounds.max } }), { costUsd: 1.23456 }, profile);
  assert.equal(costMin.text, "$1");
  assert.equal(costMax.text, "$1.2346");

  const maxLenBounds = getSegmentOptionConstraint("session_name", "maxLength");
  const longTitle = "A".repeat(120);
  const sessMin = formatSegment(createSegment("session_name", { options: { maxLength: maxLenBounds.min } }), { sessionName: longTitle }, profile);
  const sessMax = formatSegment(createSegment("session_name", { options: { maxLength: maxLenBounds.max } }), { sessionName: longTitle }, profile);
  assert.equal(displayWidth(sessMin.text), maxLenBounds.min);
  assert.equal(displayWidth(sessMax.text), maxLenBounds.max);

  // Sanity-check TARGET_OPTION_CONSTRAINTS references only known targets
  const knownTargets = new Set(TARGET_DEFINITIONS.map((t) => t.id));
  for (const targetId of Object.keys(TARGET_OPTION_CONSTRAINTS)) {
    assert.ok(knownTargets.has(targetId), `unknown target in TARGET_OPTION_CONSTRAINTS: ${targetId}`);
  }
});

test("Target native option schemas cover every Target and keep Capabilities and Status Spec in parity (including stack_with_default)", () => {
  // Every Target in TARGET_DEFINITIONS must declare its native option schema in TARGET_OPTION_CONSTRAINTS
  for (const target of TARGET_DEFINITIONS) {
    assert.ok(
      TARGET_OPTION_CONSTRAINTS[target.id],
      `TARGET_OPTION_CONSTRAINTS missing schema for Target "${target.id}"`
    );
  }

  // Defaults from normalizeTargetNative match createDefaultSpec across all 4 Targets
  const defaultSpec = createDefaultSpec("2026-12-10T00:00:00.000Z");
  assert.deepEqual(normalizeTargetNative("claude"), defaultSpec.targets.claude.native);
  assert.deepEqual(normalizeTargetNative("antigravity"), defaultSpec.targets.antigravity.native);
  assert.deepEqual(normalizeTargetNative("pi"), defaultSpec.targets.pi.native);
  assert.deepEqual(normalizeTargetNative("codex"), defaultSpec.targets.codex);

  // Returned arrays are fresh copies (mutating result does not mutate schema defaults)
  const agyA = normalizeTargetNative("antigravity");
  agyA.usageIndicators.push("quota");
  assert.deepEqual(normalizeTargetNative("antigravity").usageIndicators, []);
  const codexA = normalizeTargetNative("codex");
  codexA.items.push("hostname");
  assert.deepEqual(normalizeTargetNative("codex").items, defaultSpec.targets.codex.items);

  // Antigravity stack_with_default snake-case alias parity between Capabilities and Status Spec
  const viaSnake = normalizeTargetNative("antigravity", {
    padding: 99,
    stack_with_default: true,
    usageIndicators: ["quota", "bogus", "quota", "reset"],
  });
  assert.deepEqual(viaSnake, {
    enabled: true,
    padding: 16,
    stackWithDefault: true,
    usageIndicators: ["quota", "reset"],
  });

  // Canonical camelCase takes precedence over snake_case when both are present on the same input
  assert.equal(
    normalizeTargetNative("antigravity", { stackWithDefault: false, stack_with_default: true }).stackWithDefault,
    false
  );
  // Partial patch with snake_case alias overrides base camelCase value
  assert.equal(
    normalizeTargetNative("antigravity", { stack_with_default: true }, { enabled: false, stackWithDefault: false })
      .stackWithDefault,
    true
  );
  assert.equal(
    normalizeTargetNative("antigravity", { stack_with_default: true }, { enabled: false, stackWithDefault: false })
      .enabled,
    false
  );

  // Status Spec normalizeSpec honors stack_with_default identically to Capabilities
  const specFromSnake = normalizeSpec({
    targets: {
      antigravity: {
        native: {
          enabled: false,
          padding: 3,
          stack_with_default: true,
          usageIndicators: ["context", "unknown"],
        },
      },
      pi: {
        native: {
          liveWatch: false,
        },
      },
    },
  });
  assert.deepEqual(specFromSnake.targets.antigravity.native, {
    enabled: false,
    padding: 3,
    stackWithDefault: true,
    usageIndicators: ["context"],
  });
  assert.deepEqual(specFromSnake.targets.pi.native, {
    showExtensionStatuses: true,
    liveWatch: false,
  });
});

test("all four Target adapters stay aligned with Capabilities Target metadata and native option normalization", () => {
  const fakePorts = { home: () => "/Users/dev" };
  const adapters = listAdapters();
  assert.equal(adapters.length, TARGET_DEFINITIONS.length);

  for (const def of TARGET_DEFINITIONS) {
    const adapter = getAdapter(def.id);
    assert.ok(adapter, `missing adapter for Target "${def.id}"`);
    assert.equal(adapter.id, def.id);
    assert.equal(adapter.label, def.label);
    assert.equal(adapter.fullName, def.fullName);
    assert.equal(adapter.tier, def.tier);
    assert.equal(adapter.configPath(fakePorts), `/Users/dev/${def.configRelPath}`);
    assert.deepEqual(
      adapter.normalizeNativeOptions(),
      normalizeTargetNative(def.id),
      `${def.id} adapter default native options must match Capabilities`
    );
  }

  // Cross-seam parity across Capabilities, Status Spec, and Target adapters
  const cases = [
    {
      targetId: "claude",
      raw: { padding: 99, refreshInterval: -10, hideVimModeIndicator: 1 },
      base: { padding: 2, refreshInterval: 30, hideVimModeIndicator: false },
    },
    {
      targetId: "antigravity",
      raw: { padding: -2, stack_with_default: true, usageIndicators: ["reset", "bogus", "reset"] },
      base: { enabled: false, padding: 4, stackWithDefault: false, usageIndicators: ["quota"] },
    },
    {
      targetId: "pi",
      raw: { showExtensionStatuses: false },
      base: { showExtensionStatuses: true, liveWatch: false },
    },
  ];
  for (const tc of cases) {
    const adapter = getAdapter(tc.targetId);
    assert.deepEqual(
      adapter.normalizeNativeOptions(tc.raw, tc.base),
      normalizeTargetNative(tc.targetId, tc.raw, tc.base),
      `${tc.targetId} adapter partial normalization must match Capabilities`
    );
    const fromSpec = normalizeSpec({ targets: { [tc.targetId]: { native: tc.raw } } }).targets[tc.targetId].native;
    assert.deepEqual(
      fromSpec,
      adapter.normalizeNativeOptions(tc.raw),
      `${tc.targetId} normalizeSpec must match adapter.normalizeNativeOptions`
    );
  }

  // Codex parity between adapter and normalizeSpec (including alias normalization)
  const codexRaw = { useColors: false, items: ["model-name", "unknown-item", "model", "current-dir"] };
  const codexAdapter = getAdapter("codex");
  assert.deepEqual(
    normalizeSpec({ targets: { codex: codexRaw } }).targets.codex,
    codexAdapter.normalizeNativeOptions(codexRaw)
  );
  assert.deepEqual(
    codexAdapter.normalizeNativeOptions({ useColors: false }, { useColors: true, items: ["model"] }),
    { useColors: false, items: ["model"] }
  );
});
