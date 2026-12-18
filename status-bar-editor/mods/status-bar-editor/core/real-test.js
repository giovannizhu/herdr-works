// GPUI-free Real Test runner for Claude Code, Antigravity CLI, and Pi Coding Agent.
// Always executes against fresh ephemeral test artifacts inside runtimeDir and cleans up
// every staged file in `finally` so runtime/runner.mjs is never left stale or premature.
// Works seamlessly on Local (POSIX + Windows) and Remote SSH Target Hosts via HostPorts.

import { getTargetDefinition } from "./capabilities.js";
import {
  DEFAULT_MOCK_SCENARIO_ID,
  getMockPayloadForTarget,
  getMockPiContext,
  getTargetRealTestMeta,
} from "./mocks.js";
import { parseAnsiToSpans } from "./renderer.js";
import { isMessage, msg } from "./i18n.js";
import { buildManagedRunnerSource } from "./runtime-bundle.js";
import { buildPiExtensionSource } from "./pi-extension-bundle.js";
import {
  isWindowsHost,
  resolveNodeRuntime,
  resolveRuntimeTestPaths,
} from "./host-scripts.js";

async function readOptionalText(ports, filePath) {
  try {
    const text = await ports.readTextFile(filePath);
    return text ?? null;
  } catch {
    return null;
  }
}

async function cleanupTempFiles(ports, filePaths) {
  if (typeof ports?.unlink !== "function") return;
  for (const filePath of filePaths) {
    try {
      await ports.unlink(filePath);
    } catch {
      // Best-effort cleanup for each ephemeral file independently
    }
  }
}

export function buildRealTestErrorEnvelope({ capturedColumns, error, runtime = null }) {
  const message =
    (typeof error === "string" && error.length > 0) || isMessage(error)
      ? error
      : error?.i18n || error?.message || (error ? String(error) : msg("realTest.error.failed"));
  return {
    running: false,
    ok: false,
    exitCode: null,
    latencyMs: 0,
    stdout: "",
    stderr: "",
    spans: [],
    capturedColumns,
    ...(runtime?.runtimeName ? { runtimeName: runtime.runtimeName } : {}),
    ...(runtime?.runtimePath ? { runtimePath: runtime.runtimePath } : {}),
    error: message,
  };
}

export function buildRealTestResultEnvelope({
  execResult,
  latencyMs,
  capturedColumns,
  runtime,
  failureLabel = msg("realTest.label.realTest"),
}) {
  const stdout = String(execResult?.stdout ?? "").replace(/\r?\n$/, "");
  const stderr = String(execResult?.stderr ?? "").trim();
  const exitCode = Number(execResult?.code ?? 1);
  const ok = exitCode === 0;
  const spans = stdout ? parseAnsiToSpans(stdout) : [];

  return {
    running: false,
    ok,
    exitCode,
    latencyMs: Math.max(0, Number(latencyMs) || 0),
    stdout,
    stderr,
    spans,
    capturedColumns,
    runtimeName: runtime?.runtimeName ?? null,
    runtimePath: runtime?.runtimePath ?? null,
    error: ok ? null : stderr || msg("realTest.error.exited", { label: failureLabel, code: exitCode }),
  };
}

export async function runTimedRealTest(targetId, context, executor) {
  const { ports, runtime, paths, capturedColumns, execTimeout } = context;
  const tempFiles = [];

  const stageFile = async (filePath, content) => {
    if (!tempFiles.includes(filePath)) {
      tempFiles.push(filePath);
    }
    const prev = await readOptionalText(ports, filePath);
    await ports.writeTextFile(filePath, content, prev);
  };

  try {
    if (ports?.mkdir) {
      await ports.mkdir(paths.runtimeDir, { recursive: true });
    }

    const plan = await executor({
      ...context,
      targetId,
      stageFile,
    });

    const nowFn = typeof ports?.now === "function" ? () => ports.now() : () => Date.now();
    const started = nowFn();
    const execResult = await ports.exec(plan.command, plan.args, { timeout: execTimeout });
    const ended = nowFn();

    return buildRealTestResultEnvelope({
      execResult,
      latencyMs: Math.max(0, ended - started),
      capturedColumns,
      runtime,
      failureLabel: plan.failureLabel,
    });
  } catch (err) {
    return buildRealTestErrorEnvelope({
      capturedColumns,
      error: err,
    });
  } finally {
    await cleanupTempFiles(ports, tempFiles);
  }
}

function buildPiHarnessSource(testPiExtPath, mockData, capturedColumns) {
  return [
    `import { pathToFileURL } from "node:url";`,
    `const extUrl = pathToFileURL(${JSON.stringify(testPiExtPath)}).href;`,
    `const mod = await import(extUrl);`,
    `const d = ${JSON.stringify(mockData)};`,
    `let onStart = null; let onShutdown = null; let footer = null;`,
    `const pi = { on(ev, fn) { if (ev === "session_start") onStart = fn; if (ev === "session_shutdown") onShutdown = fn; }, registerCommand() {}, getThinkingLevel: () => d.thinkingLevel };`,
    `const ctx = { hasUI: d.hasUI, mode: d.mode, isIdle: () => d.isIdle, hasPendingMessages: () => d.hasPendingMessages, cwd: d.cwd, model: d.model, getContextUsage: () => d.contextUsage, sessionManager: { getEntries: () => d.entries, getSessionName: () => d.sessionName }, ui: { setFooter(f) { footer = typeof f === "function" ? f({ requestRender() {} }, {}, { getGitBranch: () => d.gitBranch, getExtensionStatuses: () => new Map(d.extensionStatuses), onBranchChange: () => () => {} }) : null; } } };`,
    `mod.default(pi);`,
    `if (onStart) onStart({}, ctx);`,
    `const lines = footer ? footer.render(${capturedColumns}) : [];`,
    `if (onShutdown) onShutdown({}, ctx);`,
    `if (lines.length) process.stdout.write(lines.join("\\n") + "\\n");`,
  ].join("\n");
}

function buildWindowsRunnerHarnessSource({
  targetId,
  testPayloadPath,
  testRunnerPath,
  testSpecPath,
  capturedColumns,
}) {
  return [
    `import fs from "node:fs";`,
    `import { spawnSync } from "node:child_process";`,
    `const payload = fs.readFileSync(${JSON.stringify(testPayloadPath)});`,
    `const res = spawnSync(`,
    `  process.execPath,`,
    `  [${JSON.stringify(testRunnerPath)}, ${JSON.stringify(`--agent=${targetId}`)}, ${JSON.stringify(`--spec=${testSpecPath}`)}],`,
    `  { input: payload, encoding: "utf8", env: { ...process.env, COLUMNS: ${JSON.stringify(String(capturedColumns))} } }`,
    `);`,
    `if (res.stdout) process.stdout.write(res.stdout);`,
    `if (res.stderr) process.stderr.write(res.stderr);`,
    `if (res.error) { process.stderr.write(String(res.error.message || res.error) + "\\n"); process.exit(1); }`,
    `process.exit(res.status ?? 1);`,
  ].join("\n");
}

async function preparePiExtensionTest({
  draftSpecJson,
  previewScenarioId,
  capturedColumns,
  runtime,
  paths,
  stageFile,
}) {
  const { testSpecPath, testPiExtPath, testPiHarnessPath } = paths;
  await stageFile(testSpecPath, draftSpecJson);
  await stageFile(testPiExtPath, buildPiExtensionSource({ specPath: testSpecPath, liveWatch: false }));

  const mockPi = getMockPiContext(previewScenarioId);
  const mockData = {
    cwd: mockPi.ctx.cwd,
    model: mockPi.ctx.model,
    contextUsage: mockPi.ctx.getContextUsage(),
    entries: mockPi.ctx.sessionManager.getEntries(),
    sessionName: mockPi.ctx.sessionManager.getSessionName(),
    thinkingLevel: mockPi.pi.getThinkingLevel(),
    gitBranch: mockPi.footerData.getGitBranch(),
    extensionStatuses: Array.from(mockPi.footerData.getExtensionStatuses().entries()),
    isIdle: typeof mockPi.ctx.isIdle === "function" ? Boolean(mockPi.ctx.isIdle()) : true,
    hasPendingMessages:
      typeof mockPi.ctx.hasPendingMessages === "function"
        ? Boolean(mockPi.ctx.hasPendingMessages())
        : false,
    hasUI: mockPi.ctx.hasUI !== false,
    mode: mockPi.ctx.mode || "tui",
  };
  await stageFile(testPiHarnessPath, buildPiHarnessSource(testPiExtPath, mockData, capturedColumns));

  return {
    command: runtime.runtimePath,
    args: [testPiHarnessPath],
    failureLabel: msg("realTest.label.piExtension"),
  };
}

async function prepareManagedRunnerTest({
  targetId,
  draftSpecJson,
  previewScenarioId,
  capturedColumns,
  runtime,
  paths,
  isWindows,
  stageFile,
}) {
  const { testRunnerPath, testRunnerHarnessPath, testSpecPath, testPayloadPath } = paths;
  const payload = getMockPayloadForTarget(targetId, previewScenarioId, {
    columns: capturedColumns,
  });

  // Always write a fresh ephemeral test runner so Real Test never runs stale runner.mjs
  // or leaves a premature runtime/runner.mjs on disk before first Apply.
  await stageFile(testRunnerPath, buildManagedRunnerSource());
  await stageFile(testSpecPath, draftSpecJson);
  await stageFile(testPayloadPath, JSON.stringify(payload));

  if (isWindows) {
    // Native Windows has no POSIX `sh`; run a tiny Node/Bun harness that pipes payload to stdin directly.
    await stageFile(
      testRunnerHarnessPath,
      buildWindowsRunnerHarnessSource({
        targetId,
        testPayloadPath,
        testRunnerPath,
        testSpecPath,
        capturedColumns,
      })
    );
    return {
      command: runtime.runtimePath,
      args: [testRunnerHarnessPath],
      failureLabel: msg("realTest.label.managedRunner"),
    };
  }

  return {
    command: "sh",
    args: [
      "-c",
      'COLUMNS="$5" "$1" "$2" --agent="$6" --spec="$3" < "$4"',
      "sh",
      runtime.runtimePath,
      testRunnerPath,
      testSpecPath,
      testPayloadPath,
      String(capturedColumns),
      targetId,
    ],
    failureLabel: msg("realTest.label.managedRunner"),
  };
}

const TARGET_TEST_EXECUTORS = Object.freeze({
  claude: prepareManagedRunnerTest,
  antigravity: prepareManagedRunnerTest,
  pi: preparePiExtensionTest,
});

export async function runRealTestForTarget({
  ports,
  spec,
  targetId,
  previewScenarioId = DEFAULT_MOCK_SCENARIO_ID,
  previewColumns = 120,
}) {
  const rawCols = Number(previewColumns);
  const capturedColumns = Number.isFinite(rawCols) && rawCols > 0 ? Math.floor(rawCols) : 120;
  const resolvedTarget = getTargetDefinition(targetId)?.id || "claude";
  const realTestMeta = getTargetRealTestMeta(resolvedTarget);
  const executor = TARGET_TEST_EXECUTORS[resolvedTarget];

  if (!realTestMeta.supported || !executor) {
    return buildRealTestErrorEnvelope({
      capturedColumns,
      error: realTestMeta.unsupportedReason || msg("realTest.error.unsupported", { target: resolvedTarget }),
    });
  }

  const runtime = await resolveNodeRuntime(ports);
  if (!runtime.runtimePath) {
    return buildRealTestErrorEnvelope({
      capturedColumns,
      error: runtime.error,
    });
  }

  const paths = resolveRuntimeTestPaths(ports);
  const isWindows = isWindowsHost(ports);
  const execTimeout = ports?.isRemote || ports?.machine || isWindows ? 10000 : 5000;
  const draftSpecJson = `${JSON.stringify(spec, null, 2)}\n`;

  return runTimedRealTest(
    resolvedTarget,
    {
      ports,
      spec,
      draftSpecJson,
      previewScenarioId,
      capturedColumns,
      runtime,
      paths,
      isWindows,
      execTimeout,
    },
    executor
  );
}
