import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

import { createDefaultSpec, createPresetProfile } from "../mods/status-bar-editor/core/schema.js";
import {
  getMockPayloadForTarget,
  getMockPiContext,
} from "../mods/status-bar-editor/core/mocks.js";
import {
  computeRowBudget,
  displayWidth,
  normalizeAntigravityPayload,
  normalizeClaudePayload,
  normalizePiState,
  renderStatusBar,
  spansToAnsi,
  stripAnsi,
} from "../mods/status-bar-editor/core/renderer.js";
import {
  MANAGED_RUNNER_MARKER,
  buildManagedRunnerSource,
} from "../mods/status-bar-editor/core/runtime-bundle.js";
import {
  PI_MANAGED_MARKER,
  buildPiExtensionSource,
} from "../mods/status-bar-editor/core/pi-extension-bundle.js";

async function setupRunnerFixture(t, spec) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-runner-test-"));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  const runtimeDir = path.join(dir, "runtime");
  await fs.mkdir(runtimeDir, { recursive: true });
  const specPath = path.join(dir, "spec.json");
  const runnerPath = path.join(runtimeDir, "runner.mjs");
  await fs.writeFile(specPath, JSON.stringify(spec, null, 2), "utf8");
  await fs.writeFile(runnerPath, buildManagedRunnerSource(), "utf8");
  return { dir, specPath, runnerPath };
}

function runRunner(runnerPath, stdinText, { columns = 120, args = ["--agent=claude"] } = {}) {
  return spawnSync(process.execPath, [runnerPath, ...args], {
    input: stdinText,
    encoding: "utf8",
    timeout: 5000,
    env: {
      ...process.env,
      COLUMNS: String(columns),
    },
  });
}

test("real node child-process runner matches isomorphic preview spans across scenarios, wide chars, thresholds, and narrow COLUMNS", async (t) => {
  const source = buildManagedRunnerSource();
  assert.ok(source.includes(MANAGED_RUNNER_MARKER));

  const spec = createDefaultSpec();
  spec.shared = createPresetProfile("telemetry_dense");
  spec.targets.claude.native.padding = 2;
  const { runnerPath } = await setupRunnerFixture(t, spec);

  // 1. Context critical 92% parity
  const critPayload = getMockPayloadForTarget("claude", "context_critical");
  const critRes = runRunner(runnerPath, JSON.stringify(critPayload), { columns: 120 });
  assert.equal(critRes.status, 0, critRes.stderr);

  const expectedCritRows = renderStatusBar(spec, normalizeClaudePayload(critPayload), {
    target: "claude",
    columns: 120,
    padding: 2,
  });
  const expectedCritAnsi = spansToAnsi(expectedCritRows, { hyperlinks: true });
  assert.equal(critRes.stdout.trimEnd(), expectedCritAnsi);
  assert.ok(critRes.stdout.includes("\x1b[1;31m"), "expected bold red ANSI SGR for 92% critical context");

  // 2. Wide East Asian + emoji text with narrow COLUMNS = 64
  const widePayload = {
    ...getMockPayloadForTarget("claude", "worktree_pr"),
    session_name: "🚀 ステータスバーテスト中文很长标题",
  };
  const narrowRes = runRunner(runnerPath, JSON.stringify(widePayload), { columns: 64 });
  assert.equal(narrowRes.status, 0, narrowRes.stderr);
  const budget64 = computeRowBudget(64, { target: "claude", padding: 2 });
  const plainLines = stripAnsi(narrowRes.stdout.trimEnd()).split("\n");
  assert.equal(plainLines.length, 2);
  for (const line of plainLines) {
    assert.ok(displayWidth(line) <= budget64, `line width ${displayWidth(line)} exceeded budget ${budget64}: "${line}"`);
  }

  // 3. Null / sparse payload & empty stdin never crash
  const nullRes = runRunner(runnerPath, JSON.stringify({ model: null, cost: null, context_window: null }), { columns: 80 });
  assert.equal(nullRes.status, 0, nullRes.stderr);

  const emptyRes = runRunner(runnerPath, "", { columns: 80 });
  assert.equal(emptyRes.status, 0, emptyRes.stderr);
});

test("real node child-process runner resolves git branch + dirty state from cwd with bounded timeout and 2s cache", async (t) => {
  const spec = createDefaultSpec();
  const { runnerPath, dir } = await setupRunnerFixture(t, spec);

  const cleanGitEnv = { ...process.env };
  for (const key of Object.keys(cleanGitEnv)) {
    if (key.startsWith("GIT_")) delete cleanGitEnv[key];
  }
  const git = (args, cwd) => execFileSync("git", args, { cwd, env: cleanGitEnv, stdio: "ignore" });

  const repoDir = path.join(dir, "repo");
  await fs.mkdir(repoDir, { recursive: true });
  git(["init", "-b", "feat/runner-git"], repoDir);
  await fs.writeFile(path.join(repoDir, "README.md"), "hello\n", "utf8");
  git(["add", "README.md"], repoDir);
  git(["-c", "user.email=dev@example.com", "-c", "user.name=Dev", "commit", "--no-gpg-sign", "-m", "init"], repoDir);
  // Make working tree dirty
  await fs.writeFile(path.join(repoDir, "README.md"), "modified\n", "utf8");

  const payload = {
    cwd: repoDir,
    model: { id: "claude-opus-4-6", display_name: "Opus 4.6" },
    cost: { total_cost_usd: 0.12 },
    context_window: { used_percentage: 35 },
  };

  const runClean = (stdin) =>
    spawnSync(process.execPath, [runnerPath, "--agent=claude"], {
      input: stdin,
      encoding: "utf8",
      timeout: 5000,
      env: { ...cleanGitEnv, COLUMNS: "120" },
    });

  const first = runClean(JSON.stringify(payload));
  assert.equal(first.status, 0, first.stderr);
  assert.ok(stripAnsi(first.stdout).includes("feat/runner-git*"), `expected git branch with dirty star, got: ${stripAnsi(first.stdout)}`);

  // Second run within 2s should also succeed cleanly via cache
  const second = runClean(JSON.stringify(payload));
  assert.equal(second.status, 0, second.stderr);
  assert.ok(stripAnsi(second.stdout).includes("feat/runner-git*"));
});

test("both generated bundles (Managed Runner and Pi extension) syntax-check, execute on real payloads, and match core/renderer.js", async (t) => {
  const spec = createDefaultSpec();
  spec.shared = createPresetProfile("telemetry_dense");
  spec.shared.splitDivider = "rule";
  const { dir, specPath, runnerPath } = await setupRunnerFixture(t, spec);

  const extPath = path.join(dir, "herdr-status-bar.mjs");
  const piSource = buildPiExtensionSource({ specPath, liveWatch: false });
  assert.ok(piSource.startsWith(PI_MANAGED_MARKER));
  await fs.writeFile(extPath, piSource, "utf8");

  // 1. Both generated ESM bundles compile cleanly under Node's parser
  for (const filePath of [runnerPath, extPath]) {
    const check = spawnSync(process.execPath, ["--check", filePath], { encoding: "utf8", timeout: 5000 });
    assert.equal(check.status, 0, `node --check failed for ${path.basename(filePath)}: ${check.stderr}`);
  }

  // 2. Managed Runner executes cleanly on Antigravity real payload and matches live renderer byte-for-byte
  const agyPayload = getMockPayloadForTarget("antigravity", "rate_limit", { columns: 112 });
  const agyRes = runRunner(runnerPath, JSON.stringify(agyPayload), {
    columns: 112,
    args: ["--agent=antigravity", "--no-git"],
  });
  assert.equal(agyRes.status, 0, agyRes.stderr);
  const expectedAgy = spansToAnsi(
    renderStatusBar(spec, normalizeAntigravityPayload(agyPayload), {
      target: "antigravity",
      columns: 112,
      padding: 0,
    }),
    { hyperlinks: false }
  );
  assert.equal(agyRes.stdout.trimEnd(), expectedAgy);

  // 3. Managed Runner emits Claude Code OSC 8 hyperlinks cleanly
  const prPayload = getMockPayloadForTarget("claude", "worktree_pr");
  const prRes = runRunner(runnerPath, JSON.stringify(prPayload), {
    columns: 160,
    args: ["--agent=claude", "--no-git"],
  });
  assert.equal(prRes.status, 0, prRes.stderr);
  assert.ok(prRes.stdout.includes("\x1b]8;;https://"), "expected OSC 8 hyperlink from Managed Runner");

  // 4. Pi extension loads as a standalone ES module and matches live renderer across scenarios + fallback
  const piMod = await import(`${pathToFileURL(extPath).href}?t=${Date.now()}`);
  assert.equal(typeof piMod.default, "function");

  for (const scenarioId of ["working", "context_critical"]) {
    const mock = getMockPiContext(scenarioId);
    const listeners = new Map();
    let footer = null;
    const fakePi = {
      ...mock.pi,
      on(event, fn) {
        listeners.set(event, fn);
      },
      registerCommand() {},
    };
    const fakeCtx = {
      ...mock.ctx,
      hasUI: true,
      mode: "tui",
      ui: {
        setFooter(factory) {
          footer = typeof factory === "function" ? factory({ requestRender() {} }, {}, mock.footerData) : null;
        },
        notify() {},
      },
    };

    piMod.default(fakePi);
    listeners.get("session_start")?.({}, fakeCtx);
    assert.ok(footer && typeof footer.render === "function");

    const rendered = footer.render(108);
    const expected = renderStatusBar(spec, normalizePiState(fakeCtx, mock.footerData, fakePi), {
      target: "pi",
      columns: 108,
      padding: 0,
      showExtensionStatuses: true,
    }).map((row) => spansToAnsi([row], { hyperlinks: false }));
    assert.deepEqual(rendered, expected, `Pi extension drift on scenario "${scenarioId}"`);
    listeners.get("session_shutdown")?.();
  }

  // Fallback path when spec.json is absent exercises embedded normalizePiState + formatPath + truncateToWidth
  await fs.rm(specPath, { force: true });
  const missingMock = getMockPiContext("working");
  const missingListeners = new Map();
  let fallbackFooter = null;
  piMod.default({
    ...missingMock.pi,
    on(event, fn) {
      missingListeners.set(event, fn);
    },
    registerCommand() {},
  });
  missingListeners.get("session_start")?.({}, {
    ...missingMock.ctx,
    hasUI: true,
    mode: "tui",
    ui: {
      setFooter(factory) {
        fallbackFooter = typeof factory === "function" ? factory({ requestRender() {} }, {}, missingMock.footerData) : null;
      },
      notify() {},
    },
  });
  const fallbackLines = fallbackFooter.render(40);
  assert.equal(fallbackLines.length, 1);
  assert.ok(displayWidth(fallbackLines[0]) <= 40);
  assert.ok(fallbackLines[0].length > 0);
  missingListeners.get("session_shutdown")?.();
});
