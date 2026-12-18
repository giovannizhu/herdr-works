import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import { createDefaultSpec, createPresetProfile, createSegment } from "../mods/status-bar-editor/core/schema.js";
import {
  getMockPayloadForTarget,
  getMockPiContext,
  getMockScenarioForTarget,
  getMockScenariosForTarget,
} from "../mods/status-bar-editor/core/mocks.js";
import * as rendererModule from "../mods/status-bar-editor/core/renderer.js";
import {
  EMBEDDED_RENDERER_PROFILES,
  buildEmbeddedRendererSource,
  stripAnsi,
  displayWidth,
  truncateToWidth,
  computeRowBudget,
  normalizeClaudePayload,
  normalizePayload,
  normalizePiState,
  renderStatusBar,
  spansToAnsi,
  parseAnsiToSpans,
  rowPlainText,
} from "../mods/status-bar-editor/core/renderer.js";

test("displayWidth and truncateToWidth handle ASCII, ANSI, CJK wide chars, combining marks, and emoji", () => {
  assert.equal(displayWidth("hello"), 5);
  assert.equal(displayWidth("\x1b[32mhello\x1b[0m"), 5);
  assert.equal(displayWidth("中文"), 4);
  assert.equal(displayWidth("a中b"), 4);
  assert.equal(displayWidth("e\u0301"), 1);
  assert.equal(displayWidth("🚀"), 2);
  assert.equal(displayWidth("👨‍💻"), 2);

  const truncCjk = truncateToWidth("中文测试标题", 7);
  assert.ok(displayWidth(truncCjk) <= 7, `expected <= 7, got ${displayWidth(truncCjk)} for "${truncCjk}"`);
  assert.ok(truncCjk.endsWith("…"));

  const truncEmoji = truncateToWidth("🚀 Launch feature", 6);
  assert.ok(displayWidth(truncEmoji) <= 6);
  assert.ok(truncEmoji.endsWith("…"));
});

test("computeRowBudget enforces Claude Code COLUMNS - 4 - 2*padding formula", () => {
  assert.equal(computeRowBudget(120, { target: "claude", padding: 0 }), 116);
  assert.equal(computeRowBudget(100, { target: "claude", padding: 2 }), 92);
  assert.equal(computeRowBudget(80, { target: "claude", padding: 3 }), 70);
  assert.equal(computeRowBudget(10, { target: "claude", padding: 4 }), 10);
});

test("mocks expose all 5 required Claude Code scenarios and normalize cleanly including null/absent inputs", () => {
  const claudeScenarios = getMockScenariosForTarget("claude");
  assert.deepEqual(
    claudeScenarios.map((s) => s.id),
    ["idle", "working", "context_critical", "rate_limit", "worktree_pr"]
  );

  for (const scenario of claudeScenarios) {
    const payload = getMockPayloadForTarget("claude", scenario.id);
    assert.ok(payload && typeof payload === "object");
    const norm = normalizeClaudePayload(payload);
    assert.ok(norm.modelDisplay.length > 0);
    assert.ok(norm.cwd.length > 0);
  }

  const critical = normalizeClaudePayload(getMockPayloadForTarget("claude", "context_critical"));
  assert.equal(Math.round(critical.contextUsedPct), 92);

  const worktreePr = normalizeClaudePayload(getMockPayloadForTarget("claude", "worktree_pr"));
  assert.ok(worktreePr.worktreeName);
  assert.ok(worktreePr.prNumber);
  assert.ok(worktreePr.prUrl);

  // Null / sparse payload must never throw
  const sparse = normalizeClaudePayload({
    model: null,
    cost: null,
    context_window: {
      context_window_size: 200000,
      current_usage: {
        input_tokens: 40000,
        cache_creation_input_tokens: 10000,
        cache_read_input_tokens: 50000,
      },
    },
  });
  assert.equal(sparse.contextUsedPct, 50);
  assert.equal(sparse.promptCacheHitPct, 50);
  assert.equal(sparse.costUsd, null);
  assert.equal(sparse.gitBranch, "");
});

test("renderStatusBar applies dynamic thresholds, hideWhenEmpty, budget truncation, OSC 8 links, and ANSI output", () => {
  const spec = createDefaultSpec();
  spec.shared = createPresetProfile("telemetry_dense");
  spec.targets.claude.native.padding = 2;

  const criticalState = normalizeClaudePayload(getMockPayloadForTarget("claude", "context_critical"));
  const rowsCrit = renderStatusBar(spec, criticalState, {
    target: "claude",
    columns: 100,
    padding: 2,
    now: new Date("2026-12-10T14:30:00Z"),
  });

  assert.equal(rowsCrit.length, 2);
  const budget = computeRowBudget(100, { target: "claude", padding: 2 });
  for (const row of rowsCrit) {
    assert.ok(displayWidth(rowPlainText(row)) <= budget, `row exceeded budget ${budget}: ${rowPlainText(row)}`);
  }

  // Context bar at 92% (>= crit 90) must be ansi1 + bold
  const ctxSpan = rowsCrit[0].find((s) => s.segmentType === "context_bar");
  assert.ok(ctxSpan, "expected context_bar span");
  assert.equal(ctxSpan.fg, "ansi1");
  assert.equal(ctxSpan.bold, true);

  // Narrow column test with wide CJK & emoji session title
  const cjkState = normalizeClaudePayload({
    ...getMockPayloadForTarget("claude", "worktree_pr"),
    session_name: "🚀 中文状态栏测试长标题非常长需要截断",
  });
  const narrowRows = renderStatusBar(spec, cjkState, {
    target: "claude",
    columns: 60,
    padding: 1,
  });
  const narrowBudget = computeRowBudget(60, { target: "claude", padding: 1 });
  for (const row of narrowRows) {
    assert.ok(displayWidth(rowPlainText(row)) <= narrowBudget);
  }

  // PR segment emits OSC 8 link
  const wideRows = renderStatusBar(spec, cjkState, { target: "claude", columns: 160, padding: 0 });
  const prSpan = wideRows[0].find((s) => s.segmentType === "pr");
  assert.ok(prSpan, "expected pr span");
  assert.ok(prSpan.link && prSpan.link.startsWith("https://"));

  const ansi = spansToAnsi(wideRows, { hyperlinks: true });
  assert.ok(ansi.includes("\x1b["), "expected ANSI SGR codes");
  assert.ok(ansi.includes("\x1b]8;;https://"), "expected OSC 8 hyperlink");
  assert.equal(stripAnsi(ansi).split("\n")[0], rowPlainText(wideRows[0]));

  // Mono colorMode removes fg/bg tokens
  const monoSpec = createDefaultSpec();
  monoSpec.shared.colorMode = "mono";
  monoSpec.shared.rows[0].left.push(createSegment("text", { prefix: "» ", options: { text: "HERDR" } }));
  const monoRows = renderStatusBar(monoSpec, criticalState, { target: "claude", columns: 120, padding: 0 });
  assert.ok(rowPlainText(monoRows[0]).includes("» HERDR"));
  for (const span of monoRows[0]) {
    assert.equal(span.fg, null);
    assert.equal(span.bg, null);
  }

  assert.equal(getMockScenarioForTarget("claude", "working").id, "working");
});

test("parseAnsiToSpans round-trips SGR colors, bold, dim, and OSC 8 hyperlinks", () => {
  const rows = [
    [
      { text: "Opus 4.6", fg: "ansi4", bg: null, bold: true, dim: false, link: null },
      { text: " │ ", fg: "ansi8", bg: null, bold: false, dim: true, link: null },
      { text: "PR 180", fg: "ansi6", bg: "ansi0", bold: false, dim: false, link: "https://example.com/pr/180" },
    ],
  ];
  const ansi = spansToAnsi(rows, { hyperlinks: true });
  const parsed = parseAnsiToSpans(ansi);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].length, 3);
  assert.equal(parsed[0][0].text, "Opus 4.6");
  assert.equal(parsed[0][0].fg, "ansi4");
  assert.equal(parsed[0][0].bold, true);
  assert.equal(parsed[0][1].dim, true);
  assert.equal(parsed[0][2].text, "PR 180");
  assert.equal(parsed[0][2].bg, "ansi0");
  assert.equal(parsed[0][2].link, "https://example.com/pr/180");
});

function evalEmbeddedRenderer(profile) {
  const source = buildEmbeddedRendererSource(profile);
  const exportsByProfile = {
    runner: [
      "stripAnsi",
      "displayWidth",
      "truncateToWidth",
      "computeRowBudget",
      "normalizeClaudePayload",
      "normalizeAntigravityPayload",
      "normalizePayload",
      "resolveProfileForTarget",
      "renderStatusBar",
      "spansToAnsi",
    ],
    pi: [
      "stripAnsi",
      "displayWidth",
      "truncateToWidth",
      "computeRowBudget",
      "normalizePiState",
      "formatPath",
      "resolveProfileForTarget",
      "renderStatusBar",
      "spansToAnsi",
    ],
  };
  const exportedNames = exportsByProfile[profile];
  assert.ok(Array.isArray(exportedNames), `test harness missing symbol contract for profile "${profile}"`);
  const script = new vm.Script(
    `"use strict";\n${source}\n;({ ${exportedNames.join(", ")} });`,
    { filename: `embedded-renderer-${profile}.js` }
  );
  return script.runInNewContext({});
}

test("sealed embedded renderer seam compiles cleanly in an isolated realm with zero SGR/ANSI or layout drift across every profile", () => {
  // Legacy parallel embed lists must no longer leak from core/renderer.js
  assert.equal(rendererModule.RUNTIME_EMBED_FUNCTIONS, undefined);
  assert.equal(rendererModule.PI_EMBED_FUNCTIONS, undefined);
  assert.equal(rendererModule.RUNTIME_EMBED_CONSTANTS, undefined);
  assert.deepEqual([...EMBEDDED_RENDERER_PROFILES], ["runner", "pi"]);

  for (const invalid of ["unknown", "", null, undefined, "toString", "__proto__"]) {
    assert.throws(() => buildEmbeddedRendererSource(invalid), RangeError);
  }

  // Exercise every ANSI foreground/background SGR token, bold, dim, and OSC 8 hyperlinks
  const sgrRows = [
    [
      ...Array.from({ length: 16 }, (_, idx) => ({
        text: `fg${idx}`,
        fg: `ansi${idx}`,
        bg: `ansi${15 - idx}`,
        bold: idx % 2 === 0,
        dim: idx % 3 === 0,
        link: idx === 0 ? "https://example.com/pr/42" : null,
      })),
      { text: "muted", fg: "muted", bg: null, bold: false, dim: false, link: null },
      { text: "dim", fg: "dim", bg: null, bold: false, dim: true, link: null },
    ],
  ];
  const liveSgrAnsi = spansToAnsi(sgrRows, { hyperlinks: true });
  const ansiSamples = [
    liveSgrAnsi,
    "\x1b]8;;https://example.com/a\x07BEL link\x1b]8;;\x07",
    "\x1b]8;;https://example.com/b\x1b\\ST link\x1b]8;;\x1b\\",
    "\x1b[1;31m🚀 中文e\u0301\x1b[0m",
  ];
  const fixedNow = new Date("2026-12-10T14:30:00Z");

  for (const profile of EMBEDDED_RENDERER_PROFILES) {
    const embedded = evalEmbeddedRenderer(profile);

    // 1. ANSI/SGR and display width parity
    assert.equal(embedded.spansToAnsi(sgrRows, { hyperlinks: true }), liveSgrAnsi);
    assert.equal(
      embedded.spansToAnsi(sgrRows, { hyperlinks: false }),
      spansToAnsi(sgrRows, { hyperlinks: false })
    );
    for (const sample of ansiSamples) {
      assert.equal(embedded.stripAnsi(sample), stripAnsi(sample));
      assert.equal(embedded.displayWidth(sample), displayWidth(sample));
      assert.equal(embedded.truncateToWidth(stripAnsi(sample), 8), truncateToWidth(stripAnsi(sample), 8));
    }

    // 2. End-to-end profile payload normalization + rendering parity
    const spec = createDefaultSpec();
    spec.shared = createPresetProfile("telemetry_dense");
    spec.shared.splitDivider = profile === "runner" ? "rule" : "custom";
    spec.shared.splitDividerChar = "═·";

    if (profile === "runner") {
      for (const target of ["claude", "antigravity"]) {
        for (const scenario of getMockScenariosForTarget(target)) {
          const payload = getMockPayloadForTarget(target, scenario.id);
          const renderOpts = { target, columns: 108, padding: target === "claude" ? 1 : 0, now: fixedNow };
          const ansiOpts = { hyperlinks: target === "claude" };
          const expected = spansToAnsi(
            renderStatusBar(spec, normalizePayload(target, payload), renderOpts),
            ansiOpts
          );
          const actual = embedded.spansToAnsi(
            embedded.renderStatusBar(spec, embedded.normalizePayload(target, payload), renderOpts),
            ansiOpts
          );
          assert.equal(actual, expected, `drift for runner/${target}/${scenario.id}`);
        }
      }
    } else if (profile === "pi") {
      for (const scenario of getMockScenariosForTarget("pi")) {
        const mock = getMockPiContext(scenario.id);
        const renderOpts = { target: "pi", columns: 104, padding: 0, showExtensionStatuses: true, now: fixedNow };
        const expected = spansToAnsi(
          renderStatusBar(spec, normalizePiState(mock.ctx, mock.footerData, mock.pi), renderOpts),
          { hyperlinks: false }
        );
        const actual = embedded.spansToAnsi(
          embedded.renderStatusBar(spec, embedded.normalizePiState(mock.ctx, mock.footerData, mock.pi), renderOpts),
          { hyperlinks: false }
        );
        assert.equal(actual, expected, `drift for pi/${scenario.id}`);
      }
      assert.equal(embedded.formatPath("/Users/dev/project", "basename"), "project");
    }
  }
});
