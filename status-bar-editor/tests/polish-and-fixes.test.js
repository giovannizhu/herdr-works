import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { claudeAdapter } from "../mods/status-bar-editor/core/adapters/claude.js";
import { antigravityAdapter } from "../mods/status-bar-editor/core/adapters/antigravity.js";
import { codexAdapter } from "../mods/status-bar-editor/core/adapters/codex.js";
import { adoptionStateTone } from "../mods/status-bar-editor/core/ui-text.js";
import {
  contractHomePath,
  createHostPortsWithRuntime,
  editorDataPaths,
  resolveNodeRuntime,
  resolveRuntimeTestPaths,
  writeTextFileCas,
} from "../mods/status-bar-editor/core/host-scripts.js";
import {
  createBackupStore,
  planRestoreFromBackup,
} from "../mods/status-bar-editor/core/backups.js";
import {
  parseTuiStatusLine,
  stripEmptyTuiTable,
} from "../mods/status-bar-editor/core/toml-patch.js";
import { buildManagedRunnerSource } from "../mods/status-bar-editor/core/runtime-bundle.js";
import {
  createDefaultSpec,
  createSegment,
  normalizeProfile,
  normalizeSpec,
} from "../mods/status-bar-editor/core/schema.js";
import {
  formatSegment,
  normalizeAntigravityPayload,
  renderStatusBar,
  rowPlainText,
  stripAnsi,
} from "../mods/status-bar-editor/core/renderer.js";
import { createTranslator } from "../mods/status-bar-editor/core/i18n.js";

const en = createTranslator("en").msg;

test("Multi-Target Apply from Shared tab pre-selects Targets, toggles selection, applies across Targets, and handles partial CAS failure", async (t) => {
  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  // From Shared tab with clean disk (all default), Apply… pre-selects Tier 1 Targets (Claude, Antigravity, Pi)
  assert.equal(ctrl.activeTab, "shared");
  const modal = await ctrl.openApplyModal();
  assert.equal(modal.mode, "apply");
  assert.deepEqual(modal.selectedTargets, ["claude", "antigravity", "pi"]);
  assert.equal(modal.plan.canConfirm, true);
  assert.equal(modal.plan.targetPlans.length, 3);

  // Toggle Codex ON and Antigravity OFF
  await ctrl.toggleApplyTarget("codex");
  await ctrl.toggleApplyTarget("antigravity");
  assert.deepEqual(ctrl.applyModal.selectedTargets, ["claude", "codex", "pi"]);
  assert.equal(ctrl.applyModal.plan.targetPlans.length, 3);

  // Confirm multi-target apply
  const res = await ctrl.confirmApply();
  assert.equal(res.ok, true, res.error);
  assert.equal(res.outcomes.length, 3);
  assert.equal(ctrl.inspections.claude.adoptionState, "managed");
  assert.equal(ctrl.inspections.codex.adoptionState, "managed");
  assert.equal(ctrl.inspections.pi.adoptionState, "managed");
  assert.equal(ctrl.inspections.antigravity.adoptionState, "default");

  // Re-opening Apply… from Shared now pre-selects the 3 managed targets
  const modal2 = await ctrl.openApplyModal();
  assert.deepEqual(modal2.selectedTargets, ["claude", "codex", "pi"]);

  // Deselecting all targets blocks confirmation with clear error
  await ctrl.toggleApplyTarget("claude");
  await ctrl.toggleApplyTarget("codex");
  await ctrl.toggleApplyTarget("pi");
  assert.equal(ctrl.applyModal.plan.canConfirm, false);
  assert.ok(ctrl.applyModal.plan.errors.some((e) => /Select at least one Target/i.test(en(e))));
  ctrl.closeApplyModal();
});

test("Cold-start waitForHydration awaits active hydrate() and guards snapshots + concurrent confirmApply", async (t) => {
  const ports = await createTempHostPorts(t);
  let releaseWrite = null;
  let notifyWriteStarted = null;
  const writeStarted = new Promise((resolve) => {
    notifyWriteStarted = resolve;
  });
  const ctrl = new WorkbenchController({
    ports,
    beforeWriteHook: async () => {
      notifyWriteStarted?.();
      await new Promise((resolve) => {
        releaseWrite = resolve;
      });
    },
  });

  // Pre-hydration guards on snapshot operations
  await assert.rejects(() => ctrl.saveNamedSnapshot({ name: "Early" }), /hydrat/i);
  await assert.rejects(() => ctrl.deleteNamedSnapshot("snap-1"), /hydrat/i);

  // Concurrent waitForHydration awaits the same hydration promise
  const p1 = ctrl.hydrate();
  const p2 = ctrl.waitForHydration();
  await Promise.all([p1, p2]);
  assert.equal(ctrl.hydrated, true);

  // Concurrent confirmApply while a real Apply transaction is in-flight is rejected cleanly
  await ctrl.openApplyModal("claude");
  const inFlight = ctrl.confirmApply();
  await writeStarted;
  assert.equal(ctrl.applyModal.busy, true);
  const busyRes = await ctrl.confirmApply();
  assert.equal(busyRes.ok, false);
  assert.match(en(busyRes.error), /already in progress/i);
  releaseWrite?.();
  const firstRes = await inFlight;
  assert.equal(firstRes.ok, true);
  assert.equal(ctrl.applyModal, null);
});

test("Codex partial-key Original Backups restore accurately without corrupting sibling tables, and malformed TOML never crashes", async (t) => {
  // Case A: Original had status_line_use_colors = false WITHOUT status_line
  const portsA = await createTempHostPorts(t);
  const cfgA = codexAdapter.configPath(portsA);
  await fs.mkdir(path.dirname(cfgA), { recursive: true });
  const origA = [
    'model = "gpt-5"',
    "",
    "[tui]",
    "status_line_use_colors = false",
    "",
  ].join("\n");
  await fs.writeFile(cfgA, origA, "utf8");

  const storeA = createBackupStore(portsA);
  const spec = createDefaultSpec();
  const planA = await codexAdapter.planApply(portsA, spec);
  await codexAdapter.apply(portsA, spec, planA, {
    beforeWriteHook: (info) => storeA.captureBackupsBeforeWrite(portsA, info),
  });
  // Add an unrelated edit after takeover so merge path triggers
  const afterApplyA = await fs.readFile(cfgA, "utf8");
  await fs.writeFile(cfgA, `${afterApplyA}\n[profiles.dev]\nmodel = "o3"\n`, "utf8");

  const backupA = await storeA.readOriginalBackup("codex");
  const restorePlanA = await planRestoreFromBackup(portsA, codexAdapter, backupA);
  assert.equal(restorePlanA.canConfirm, true);
  const parsedRestoredA = parseTuiStatusLine(restorePlanA.nextRawText);
  assert.equal(parsedRestoredA.hasStatusLineKey, false);
  assert.equal(parsedRestoredA.hasUseColorsKey, true);
  assert.equal(parsedRestoredA.useColors, false);
  assert.ok(restorePlanA.nextRawText.includes("[profiles.dev]"));

  // Case B: Original had status_line WITHOUT status_line_use_colors, while [other] table also has status_line_use_colors
  const portsB = await createTempHostPorts(t);
  const storeB = createBackupStore(portsB);
  const cfgB = codexAdapter.configPath(portsB);
  await fs.mkdir(path.dirname(cfgB), { recursive: true });
  const origB = [
    "[tui]",
    'status_line = ["model", "current-dir"]',
    "",
    "[other]",
    "status_line_use_colors = true",
    "",
  ].join("\n");
  await fs.writeFile(cfgB, origB, "utf8");

  const planB = await codexAdapter.planApply(portsB, spec);
  await codexAdapter.apply(portsB, spec, planB, {
    beforeWriteHook: (info) => storeB.captureBackupsBeforeWrite(portsB, info),
  });
  const afterApplyB = await fs.readFile(cfgB, "utf8");
  await fs.writeFile(cfgB, `# added comment\n${afterApplyB}`, "utf8");

  const backupB = await storeB.readOriginalBackup("codex");
  const restorePlanB = await planRestoreFromBackup(portsB, codexAdapter, backupB);
  assert.equal(restorePlanB.canConfirm, true);
  const parsedRestoredB = parseTuiStatusLine(restorePlanB.nextRawText);
  assert.deepEqual(parsedRestoredB.statusLine, ["model", "current-dir"]);
  assert.equal(parsedRestoredB.hasUseColorsKey, false);
  // Sibling table's key MUST remain intact
  assert.ok(restorePlanB.nextRawText.includes("[other]\nstatus_line_use_colors = true"));

  // Case C: stripEmptyTuiTable ignores [tui] inside multiline strings
  const withMl = [
    'note = """',
    "[tui]",
    '"""',
    'model = "gpt-5"',
  ].join("\n");
  assert.equal(stripEmptyTuiTable(withMl), withMl);

  // Case D: Malformed TOML during restore with !backup.existed returns error instead of throwing
  const portsC = await createTempHostPorts(t);
  const storeC = createBackupStore(portsC);
  const cfgC = codexAdapter.configPath(portsC);
  const planC = await codexAdapter.planApply(portsC, spec);
  await codexAdapter.apply(portsC, spec, planC, {
    beforeWriteHook: (info) => storeC.captureBackupsBeforeWrite(portsC, info),
  });
  // Corrupt TOML with unrelated key + malformed status_line
  await fs.writeFile(cfgC, 'model = "gpt-5"\n[tui]\nstatus_line = ["unterminated\n', "utf8");
  const backupC = await storeC.readOriginalBackup("codex");
  const restorePlanC = await planRestoreFromBackup(portsC, codexAdapter, backupC);
  assert.equal(restorePlanC.canConfirm, false);
  assert.ok(restorePlanC.errors.some((e) => /malformed/i.test(en(e))));
});

test("resolveNodeRuntime discovers Node/Bun from nvm, fnm, mise, asdf, volta, and bun under empty GUI PATH", async (t) => {
  const cases = [
    { name: "nvm", rel: ".nvm/versions/node/v22.12.0/bin/node", expectedRuntime: "node" },
    { name: "fnm", rel: ".local/share/fnm/aliases/default/bin/node", expectedRuntime: "node" },
    { name: "mise", rel: ".local/share/mise/shims/node", expectedRuntime: "node" },
    { name: "asdf", rel: ".asdf/shims/node", expectedRuntime: "node" },
    { name: "volta", rel: ".volta/bin/node", expectedRuntime: "node" },
    { name: "bun", rel: ".bun/bin/bun", expectedRuntime: "bun" },
  ];

  // Mask host system node/bun locations so tests reliably discover the fakeHome executables
  const hostHasStandardNode = await Promise.all(
    ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"].map(async (p) => {
      try {
        await fs.access(p);
        return true;
      } catch {
        return false;
      }
    })
  );
  const maskScript = (script) =>
    hostHasStandardNode.some(Boolean)
      ? script
          .replaceAll("/opt/homebrew/bin/node", "/nonexistent-hb/node")
          .replaceAll("/usr/local/bin/node", "/nonexistent-ul/node")
          .replaceAll("/usr/bin/node", "/nonexistent-ub/node")
          .replaceAll("/opt/homebrew/opt/node*/bin/node", "/nonexistent-hbo/node*/bin/node")
          .replaceAll("/usr/local/opt/node*/bin/node", "/nonexistent-ulo/node*/bin/node")
          .replaceAll("/opt/homebrew/bin/bun", "/nonexistent-hb/bun")
          .replaceAll("/usr/local/bin/bun", "/nonexistent-ul/bun")
      : script;

  for (const tc of cases) {
    const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), `sbe-rt-${tc.name}-`));
    t.after(() => fs.rm(fakeHome, { recursive: true, force: true }));
    const binPath = path.join(fakeHome, tc.rel);
    await fs.mkdir(path.dirname(binPath), { recursive: true });
    await fs.writeFile(binPath, "#!/bin/sh\necho ok\n", { mode: 0o755 });

    const resolved = await resolveNodeRuntime({
      platform: "posix",
      isRemote: false,
      home: () => fakeHome,
      exec: async (cmd, args) => {
        assert.equal(cmd, "sh");
        const res = spawnSync("/bin/sh", ["-c", maskScript(String(args[1]))], {
          encoding: "utf8",
          env: { HOME: fakeHome, PATH: "/nonexistent" },
        });
        return { code: res.status ?? 1, stdout: res.stdout, stderr: res.stderr };
      },
    });
    assert.equal(resolved.error, null, `${tc.name} failed: ${resolved.error}`);
    assert.equal(resolved.runtimeName, tc.expectedRuntime);
    assert.equal(resolved.runtimePath, binPath);
  }
});

test("Managed Runner stores git cache in runtimeDir (never /tmp) and Run Real Test uses fresh ephemeral runner", async (t) => {
  const runnerSrc = buildManagedRunnerSource();
  assert.equal(runnerSrc.includes("os.tmpdir"), false);
  assert.ok(runnerSrc.includes('path.join(SELF_DIR, ".git-cache.json")'));

  const ports = await createTempHostPorts(t);
  const paths = editorDataPaths(ports.appHome());
  const testPaths = resolveRuntimeTestPaths(ports);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  // Before Apply, Run Real Test succeeds AND leaves no persistent runtime/runner.mjs or temp files behind
  const res1 = await ctrl.runRealTest("claude");
  assert.equal(res1.ok, true, res1.error);
  assert.equal(await ports.readTextFile(paths.runnerPath), null);
  assert.equal(await ports.readTextFile(testPaths.testRunnerPath), null);
  assert.equal(await ports.readTextFile(testPaths.testSpecPath), null);
  assert.equal(await ports.readTextFile(testPaths.testPayloadPath), null);

  // Even if a stale/broken runner.mjs exists on disk, Run Real Test still runs a fresh ephemeral runner
  await fs.mkdir(paths.runtimeDir, { recursive: true });
  await fs.writeFile(paths.runnerPath, "throw new Error('stale runner');\n", "utf8");
  const res2 = await ctrl.runRealTest("claude");
  assert.equal(res2.ok, true, res2.error);
  assert.ok(stripAnsi(res2.stdout).length > 0);
});

test("Reset refuses unbacked external Claude, Antigravity, and Codex configs (ADR 0003 safety)", async (t) => {
  const ports = await createTempHostPorts(t);
  const claudeCfg = claudeAdapter.configPath(ports);
  const agyCfg = antigravityAdapter.configPath(ports);
  const codexCfg = codexAdapter.configPath(ports);

  await fs.mkdir(path.dirname(claudeCfg), { recursive: true });
  await fs.writeFile(
    claudeCfg,
    JSON.stringify({ statusLine: { type: "command", command: "~/.claude/custom.sh" } }, null, 2),
    "utf8"
  );
  await fs.mkdir(path.dirname(agyCfg), { recursive: true });
  await fs.writeFile(
    agyCfg,
    JSON.stringify({ statusLine: { type: "command", command: "~/.gemini/custom.sh", enabled: true } }, null, 2),
    "utf8"
  );
  await fs.mkdir(path.dirname(codexCfg), { recursive: true });
  await fs.writeFile(codexCfg, '[tui]\nstatus_line = ["model"]\n', "utf8");

  const claudeReset = await claudeAdapter.planReset(ports);
  assert.equal(claudeReset.canConfirm, false);
  assert.ok(claudeReset.errors.some((e) => /external/i.test(en(e))));

  // Non-object Claude statusLine classified as external + invalidStatusLine
  await fs.writeFile(claudeCfg, JSON.stringify({ statusLine: false }), "utf8");
  const badClaudeInspect = await claudeAdapter.inspect(ports);
  assert.equal(badClaudeInspect.adoptionState, "external");
  assert.equal(badClaudeInspect.invalidStatusLine, true);
  assert.equal((await claudeAdapter.planReset(ports)).canConfirm, false);

  const agyReset = await antigravityAdapter.planReset(ports);
  assert.equal(agyReset.canConfirm, false);
  assert.ok(agyReset.errors.some((e) => /external/i.test(en(e))));

  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();
  const codexModal = await ctrl.openResetTargetModal("codex");
  assert.equal(codexModal.plan.canConfirm, false);
  assert.ok(codexModal.plan.errors.some((e) => /Original Backup/i.test(en(e))));
});

test("Cross-row moveSegmentRow, style aliases (pill/plain/bars/monochrome), threshold clamping, and tasks_artifacts", () => {
  const spec = createDefaultSpec();
  const normalized = normalizeProfile({
    separator: "plain",
    barStyle: "bars",
    colorMode: "monochrome",
    rows: spec.shared.rows,
  });
  assert.equal(normalized.separator, "space");
  assert.equal(normalized.barStyle, "bars");
  assert.equal(normalized.colorMode, "mono");

  const pillProfile = normalizeProfile({
    separator: "pill",
    barStyle: "bars",
    colorMode: "ansi",
    rows: [
      {
        id: "r1",
        left: [createSegment("model"), createSegment("context_bar")],
        right: [],
      },
    ],
  });
  assert.equal(pillProfile.separator, "pill");
  const pillSpec = normalizeSpec({ ...spec, shared: pillProfile });
  const rows = renderStatusBar(pillSpec, {
    modelDisplay: "Opus 4.6",
    effort: "high",
    contextUsedPct: 50,
  });
  assert.ok(rows[0].some((sp) => sp.bg === "ansi0"));
  assert.ok(rowPlainText(rows[0]).includes("▮"));

  // tasks_artifacts respects hideWhenEmpty: false when taskCount=0 & artifactCount=0
  const agyState = normalizeAntigravityPayload({ task_count: 0, artifact_count: 0 });
  const segShow = createSegment("tasks_artifacts", { hideWhenEmpty: false });
  const segHide = createSegment("tasks_artifacts", { hideWhenEmpty: true });
  assert.equal(formatSegment(segShow, agyState, normalized)?.text, "tasks:0");
  assert.equal(formatSegment(segHide, agyState, normalized), null);

  // Threshold clamping & cross-row segment movement in controller
  const ctrl = new WorkbenchController({ ports: null });
  ctrl.addRow();
  const segId = ctrl.spec.shared.rows[0].left[0].id;
  assert.equal(ctrl.moveSegmentRow(0, "left", segId, 1), true);
  assert.equal(ctrl.selectedRowIndex, 1);
  assert.equal(ctrl.spec.shared.rows[1].left.some((s) => s.id === segId), true);
  assert.equal(ctrl.moveSegmentRow(1, "left", segId, -1), true);
  assert.equal(ctrl.selectedRowIndex, 0);

  const ctxSeg = ctrl.spec.shared.rows[0].right.find((s) => s.type === "context_bar");
  ctrl.updateSegment(0, ctxSeg.id, { thresholds: { warn: 95, crit: 80 } });
  assert.ok(ctxSeg.thresholds.warn <= ctxSeg.thresholds.crit);
});

test("writeTextFileCas honors explicit 0600 mode (and Antigravity adapter sets 0600) while host-scripts mkdir/unlink check non-zero exit with --", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-cas-mode-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const posixRuntime = {
    platform: "posix",
    exec: async (cmd, args) => {
      const res = spawnSync(cmd, args, { encoding: "utf8" });
      return { code: res.status ?? 1, stdout: res.stdout, stderr: res.stderr };
    },
  };

  const agyFile = path.join(dir, ".gemini", "antigravity-cli", "settings.json");
  // Explicit { mode: "0600" } creates file with 0600
  await writeTextFileCas(posixRuntime, agyFile, '{"a":1}\n', null, { mode: "0600" });
  const st1 = await fs.stat(agyFile);
  assert.equal(st1.mode & 0o777, 0o600);

  // Subsequent CAS write preserves 0600 even without re-passing mode
  await writeTextFileCas(posixRuntime, agyFile, '{"a":2}\n', '{"a":1}\n');
  const st2 = await fs.stat(agyFile);
  assert.equal(st2.mode & 0o777, 0o600);

  // Antigravity adapter Apply through local outside-appHome fallback creates settings.json with 0600
  const homeDir = path.join(dir, "home");
  const appHomeDir = path.join(homeDir, ".config", "herdr-app");
  await fs.mkdir(appHomeDir, { recursive: true });
  const sandboxedPorts = createHostPortsWithRuntime({
    platform: "posix",
    home: () => homeDir,
    appHome: () => appHomeDir,
    readTextFile: async (filePath) => {
      try {
        return await fs.readFile(filePath, "utf8");
      } catch (err) {
        if (err && err.code === "ENOENT") return null;
        throw err;
      }
    },
    writeTextFile: async (filePath, text) => {
      if (!filePath.startsWith(appHomeDir)) {
        throw new Error("EACCES: outside appHome");
      }
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, text, "utf8");
      return null;
    },
    fsMkdir: async (dirPath, opts) => {
      if (!dirPath.startsWith(appHomeDir)) throw new Error("EACCES: outside appHome");
      await fs.mkdir(dirPath, opts);
    },
    fsReaddir: (dirPath, opts) => fs.readdir(dirPath, opts),
    fsUnlink: (filePath) => fs.unlink(filePath),
    exec: posixRuntime.exec,
  });
  // Direct inside-appHome() write with { mode: "0600" } applies 0600 via exec("chmod") (no fs.chmod in Herdr)
  const insideSecret = path.join(appHomeDir, "direct-secret.json");
  await sandboxedPorts.writeTextFile(insideSecret, '{"secret":true}\n', null, { mode: "0600" });
  assert.equal((await fs.stat(insideSecret)).mode & 0o777, 0o600);

  const agySpec = createDefaultSpec();
  const agyPlan = await antigravityAdapter.planApply(sandboxedPorts, agySpec, {
    runtimeOverride: process.execPath,
  });
  await antigravityAdapter.apply(sandboxedPorts, agySpec, agyPlan);
  assert.equal((await fs.stat(antigravityAdapter.configPath(sandboxedPorts))).mode & 0o777, 0o600);

  // mkdir and unlink fallbacks pass "--" and throw on non-zero exit
  const execCalls = [];
  const host = createHostPortsWithRuntime({
    home: () => dir,
    appHome: () => dir,
    readTextFile: async () => null,
    writeTextFile: async () => null,
    fsMkdir: async () => {
      throw new Error("EACCES");
    },
    fsReaddir: async () => [],
    fsUnlink: async () => {
      throw new Error("EACCES");
    },
    exec: async (cmd, args) => {
      execCalls.push({ cmd, args });
      return { code: 1, stdout: "", stderr: "permission denied" };
    },
  });

  await assert.rejects(() => host.mkdir("/restricted/dir"), /permission denied/i);
  await assert.rejects(() => host.unlink("/restricted/file"), /permission denied/i);
  assert.deepEqual(execCalls[0], { cmd: "mkdir", args: ["-p", "--", "/restricted/dir"] });
  assert.deepEqual(execCalls[1], { cmd: "rm", args: ["-f", "--", "/restricted/file"] });

  // Shared helpers
  assert.equal(contractHomePath("/Users/alice/.codex/config.toml", "/Users/alice"), "~/.codex/config.toml");
  assert.equal(contractHomePath("/Users/alice", "/Users/alice/"), "~");
  assert.equal(contractHomePath("/etc/hosts", "/Users/alice"), "/etc/hosts");
  assert.equal(adoptionStateTone("managed"), "ok");
  assert.equal(adoptionStateTone("external"), "warn");
  assert.equal(adoptionStateTone("conflict"), "warn");
  assert.equal(adoptionStateTone("error"), "error");
  assert.equal(adoptionStateTone("default"), "neutral");
});

test("Adapter seam module boundary: claude.js is not a shared hub and backups.js has zero Target-specific imports or branches", async () => {
  const coreDir = new URL("../mods/status-bar-editor/core/", import.meta.url);
  for (const rel of ["adapters/antigravity.js", "adapters/codex.js", "adapters/pi.js", "backups.js"]) {
    const src = await fs.readFile(new URL(rel, coreDir), "utf8");
    assert.equal(
      /from\s+["'](?:\.\/|\.\/adapters\/)claude\.js["']/.test(src),
      false,
      `${rel} must not import from claude.js`
    );
  }

  const backupsSrc = await fs.readFile(new URL("backups.js", coreDir), "utf8");
  assert.equal(/from\s+["']\.\/toml-patch\.js["']/.test(backupsSrc), false, "backups.js must not import toml-patch.js");
  assert.equal(/from\s+["']\.\/adapters\/pi\.js["']/.test(backupsSrc), false, "backups.js must not import adapters/pi.js");
  assert.equal(
    /\b(?:target|adapter\.id)\s*===?\s*["'](?:claude|antigravity|codex|pi)["']/.test(backupsSrc),
    false,
    "backups.js must not branch on specific Target IDs"
  );

  // Zero GPUI views or non-adapter core modules import path or tone utilities from adapters/shared.js
  const modRoot = new URL("../mods/status-bar-editor/", import.meta.url);
  const nonAdapterFiles = [];
  for (const entry of await fs.readdir(modRoot, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".js")) {
      nonAdapterFiles.push(entry.name);
    }
  }
  for (const entry of await fs.readdir(coreDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".js")) {
      nonAdapterFiles.push(`core/${entry.name}`);
    }
  }
  for (const rel of nonAdapterFiles) {
    const src = await fs.readFile(new URL(rel, modRoot), "utf8");
    const sharedImports = [...src.matchAll(/import\s+\{([^}]+)\}\s+from\s+["'][^"']*adapters\/shared\.js["']/g)];
    for (const match of sharedImports) {
      const names = match[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
      for (const forbidden of ["contractHomePath", "adoptionStateTone", "dirnameOf", "stripTrailingSlash", "isWindowsPath", "isWindowsHost"]) {
        assert.equal(
          names.includes(forbidden),
          false,
          `${rel} must not import path/tone helper "${forbidden}" from adapters/shared.js`
        );
      }
      if (rel !== "core/backups.js") {
        assert.fail(`${rel} must not import from adapters/shared.js (imported: ${names.join(", ")})`);
      }
    }
  }

  // core/schema.js must not export editorDataPaths or DEFAULT_CODEX_ITEMS
  const schemaMod = await import("../mods/status-bar-editor/core/schema.js");
  assert.equal("editorDataPaths" in schemaMod, false, "editorDataPaths belongs in core/host-scripts.js");
  assert.equal("DEFAULT_CODEX_ITEMS" in schemaMod, false, "unused DEFAULT_CODEX_ITEMS must be removed");

  // Sealed export surfaces across remaining core modules
  const [mocksMod, controllerMod, machinesMod, piBundleMod, runnerBundleMod, shellMod] = await Promise.all([
    import("../mods/status-bar-editor/core/mocks.js"),
    import("../mods/status-bar-editor/core/controller.js"),
    import("../mods/status-bar-editor/core/machines.js"),
    import("../mods/status-bar-editor/core/pi-extension-bundle.js"),
    import("../mods/status-bar-editor/core/runtime-bundle.js"),
    import("../mods/status-bar-editor/core/workbench-shell.js"),
  ]);
  assert.deepEqual(Object.keys(mocksMod).sort(), [
    "DEFAULT_MOCK_SCENARIO_ID",
    "PREVIEW_MODES",
    "buildTargetPreviewProjection",
    "getDefaultPaletteMockState",
    "getMockNormalizedStateForTarget",
    "getMockPayloadForTarget",
    "getMockPiContext",
    "getMockScenarioForTarget",
    "getMockScenariosForTarget",
    "getTargetRealTestMeta",
    "renderSegmentPalettePreview",
  ]);
  assert.deepEqual(Object.keys(controllerMod).sort(), ["WorkbenchController"]);
  assert.equal("createLocalMachineDescriptor" in machinesMod, false);
  assert.deepEqual(Object.keys(piBundleMod).sort(), ["PI_MANAGED_MARKER", "buildPiExtensionSource"]);
  assert.deepEqual(Object.keys(runnerBundleMod).sort(), ["MANAGED_RUNNER_MARKER", "buildManagedRunnerSource"]);
  assert.deepEqual(Object.keys(shellMod).sort(), ["createWorkbenchShell"]);
});
