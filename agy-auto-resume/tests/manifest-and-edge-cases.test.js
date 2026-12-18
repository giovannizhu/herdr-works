import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as protocolModule from "../mods/agy-auto-resume/core/protocol.js";
import * as hostProjectionModule from "../mods/agy-auto-resume/core/host-projection.js";
import * as controllerModule from "../mods/agy-auto-resume/core/controller.js";
import * as scaleModule from "../mods/agy-auto-resume/core/scale.js";
import { createAutoResumeController } from "../mods/agy-auto-resume/core/controller.js";
import { parseSettingsExtensionManifest } from "../../arbor/mods/arbor-sidebar/core/settings-extensions.js";
import { localizeMessage } from "../mods/agy-auto-resume/core/i18n.js";

// Core modules emit i18n message descriptors; assert on their English rendering.
const en = (value) => localizeMessage("en", value);

const modDir = fileURLToPath(new URL("../mods/agy-auto-resume/", import.meta.url));
const coreDir = fileURLToPath(new URL("../mods/agy-auto-resume/core/", import.meta.url));
const fixturesDir = fileURLToPath(new URL("./fixtures/", import.meta.url));
const fixtureText = (name) => readFileSync(`${fixturesDir}${name}.json`, "utf8");

const BASE_NOW = Date.parse("2026-04-01T10:00:00Z");

test("mod.json declares standalone palette, 480x540 dialog, 320px panel size, and valid Arbor Settings extension", () => {
  const raw = readFileSync(`${modDir}mod.json`, "utf8");
  const manifest = JSON.parse(raw);

  assert.equal(manifest.size, 320);
  assert.deepEqual(manifest.overlay, { kind: "dialog", width: 480, height: 540 });
  assert.ok(Array.isArray(manifest.palette) && manifest.palette.length >= 1);
  const primaryPalette = manifest.palette.find((p) => p.title === "Agy Auto Resume");
  assert.ok(primaryPalette, "palette must register 'Agy Auto Resume'");
  assert.equal(primaryPalette.command, "mod.open");
  assert.deepEqual(primaryPalette.args, { name: "agy-auto-resume" });

  // Validate directly against Arbor Settings' own manifest parser (ADR 0017)
  const parsed = parseSettingsExtensionManifest(raw, "agy-auto-resume");
  assert.deepEqual(parsed, {
    id: "agy-auto-resume",
    modName: "agy-auto-resume",
    title: "Auto Resume",
    order: 50,
    titles: {
      "zh-CN": "自动恢复",
      "zh-TW": "自動恢復",
      ja: "自動再開",
      ko: "자동 재개",
      es: "Reanudación",
      fr: "Reprise auto",
      de: "Fortsetzen",
    },
  });
});

test("controller preserves host state and surfaces actionError when CLI returns an error envelope, non-zero stderr, or times out", async () => {
  const toggleCalls = [];
  let failCancelWithStderr = false;

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => [{ name: null, layout: "ready" }],
    exec: async (cmd, args) => {
      if (args[0] === "status") {
        return { code: 0, stdout: fixtureText("status-running-queued"), stderr: "" };
      }
      if (args[0] === "cancel") {
        if (failCancelWithStderr) {
          return { code: 1, stdout: "", stderr: "cannot acquire lock file" };
        }
        return { code: 2, stdout: fixtureText("error-usage"), stderr: "" };
      }
      if (args[0] === "disable") {
        toggleCalls.push(cmd);
        throw new Error("`herdr.exec`: herdr-agy-resume took longer than 15 s and was stopped");
      }
      throw new Error(`unexpected ${args}`);
    },
  });

  await controller.refresh();
  assert.equal(controller.getState().hosts[0].snapshot.queue.length, 3);

  await controller.cancelIncident("local", "t84");
  const afterErr = controller.getState().hosts[0];
  assert.equal(afterErr.state, "ready_queued", "failed mutation keeps current host state intact");
  assert.equal(afterErr.snapshot.queue.length, 3);
  assert.match(en(afterErr.actionError), /cancel requires a terminal ID/i);

  // Non-zero exit with non-JSON stderr surfaces stderr directly instead of dropping it.
  failCancelWithStderr = true;
  await controller.cancelIncident("local", "t84");
  assert.match(en(controller.getState().hosts[0].actionError), /cannot acquire lock file/i);

  await controller.toggleHost("local", false);
  const afterTimeout = controller.getState().hosts[0];
  assert.deepEqual(toggleCalls, ["herdr-agy-resume"], "timed-out mutation is never retried on another binary");
  assert.match(en(afterTimeout.actionError), /timed out/i);
});

test("controller adapts dynamically as machines connect or go offline across refreshes", async () => {
  let machineSnapshot = [{ name: null, layout: "ready" }];

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => machineSnapshot,
    exec: async (_cmd, _args, opts) => {
      if (!opts?.on) {
        return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      }
      return { code: 0, stdout: fixtureText("status-running-queued"), stderr: "" };
    },
  });

  await controller.refresh();
  assert.deepEqual(
    controller.getState().hosts.map((h) => [h.key, h.state]),
    [["local", "ready_empty"]],
  );

  // Remote host connects with pre-installed Host Daemon -> adapts automatically
  machineSnapshot = [
    { name: null, layout: "ready" },
    { name: "eu-vps", layout: "ready" },
  ];
  await controller.refresh();
  assert.deepEqual(
    controller.getState().hosts.map((h) => [h.key, h.state]),
    [
      ["local", "ready_empty"],
      ["eu-vps", "ready_queued"],
    ],
  );

  // Remote host goes offline -> calm offline status, never Not installed
  machineSnapshot = [
    { name: null, layout: "ready" },
    { name: "eu-vps", layout: "unavailable" },
  ];
  await controller.refresh();
  assert.deepEqual(
    controller.getState().hosts.map((h) => [h.key, h.state]),
    [
      ["local", "ready_empty"],
      ["eu-vps", "offline"],
    ],
  );
});

test("architecture hygiene: no inverted controller->projection dep, flat slot renderer, single onHostAction seam, and dead exports removed", () => {
  const controllerSrc = readFileSync(`${coreDir}controller.js`, "utf8");
  const hostCardSrc = readFileSync(`${modDir}host-card.js`, "utf8");
  const mainSrc = readFileSync(`${modDir}main.js`, "utf8");

  assert.ok(
    !/host-projection\.js/.test(controllerSrc),
    "controller.js must not import host-projection.js",
  );
  assert.ok(
    !/\bonChange\b/.test(controllerSrc),
    "controller.js must not carry dead onChange port plumbing",
  );
  assert.ok(
    !/\b(host|card)\.(state|busyAction)\b/.test(hostCardSrc),
    "host-card.js must render discriminated slots without switching on raw state or busyAction",
  );
  assert.ok(
    hostCardSrc.includes("actions.onHostAction("),
    "host-card.js must dispatch descriptor buttons through actions.onHostAction",
  );
  assert.ok(
    mainSrc.includes("onHostAction:"),
    "main.js must expose single onHostAction callback to host-card.js",
  );
  for (const removedPassThrough of [
    "dispatchHostButton",
    "onInstall",
    "onCompleteSetup",
    "onUpdate",
    "onRetry",
    "onRestartDaemon",
  ]) {
    assert.ok(
      !hostCardSrc.includes(removedPassThrough),
      `host-card.js must not keep removed pass-through ${removedPassThrough}`,
    );
    assert.ok(
      !mainSrc.includes(removedPassThrough),
      `main.js must not keep removed pass-through ${removedPassThrough}`,
    );
  }

  // Dead / shallow exports stay removed.
  assert.equal("disabledInk" in scaleModule, false);
  assert.equal("canStartLiveRuntime" in controllerModule, false);
  assert.equal("LOCAL_MACHINE_KEY" in hostProjectionModule, false);
  assert.equal("LOCAL_MACHINE_LABEL" in hostProjectionModule, false);
  for (const removed of [
    "buildVersionArgs",
    "buildStatusArgs",
    "buildInstallArgs",
    "buildToggleArgs",
    "buildCancelArgs",
    "buildDaemonArgs",
    "resolveExecutables",
    "runHostCommand",
    "parseCliJson",
  ]) {
    assert.equal(removed in protocolModule, false, `protocol.js must not export ${removed}`);
  }
});

test("mod hygiene: core/ is GPUI-free, zero cross-mod imports, view modules <= 800 lines, and no attention colors for daemon health", () => {
  const coreFiles = readdirSync(coreDir).filter((f) => f.endsWith(".js"));
  assert.ok(coreFiles.length >= 4);
  const runtimeImportRe = /(?:import|export)[^"'`]*["'](gpui-kit|gpui-base|herdr)["']/;
  for (const file of coreFiles) {
    const src = readFileSync(`${coreDir}${file}`, "utf8");
    assert.ok(!runtimeImportRe.test(src), `${file} must remain GPUI-free`);
    assert.ok(!/from\s+["']\.\.\//.test(src), `${file} must not cross mod boundary`);
  }

  const viewFiles = readdirSync(modDir).filter((f) => f.endsWith(".js"));
  assert.ok(viewFiles.includes("main.js"));
  for (const file of viewFiles) {
    const src = readFileSync(`${modDir}${file}`, "utf8");
    const lines = src.split("\n").length;
    assert.ok(lines <= 800, `${file} has ${lines} lines (cap 800)`);
    assert.ok(!/from\s+["']\.\.\//.test(src), `${file} must not cross mod boundary`);
    assert.ok(
      !/\bt\.(working|blocked|done)\b/.test(src),
      `${file} must never reuse agent-attention colors (working/blocked/done) for Host Daemon health`,
    );
  }
});

test("scroll container hygiene: host cards & embedded toolbar use flex_none and body scrollbar is always mode with flex_none wrapper", () => {
  const hostCardSrc = readFileSync(`${modDir}host-card.js`, "utf8");
  const mainSrc = readFileSync(`${modDir}main.js`, "utf8");

  const hostCardRoot = /export function renderHostCard[\s\S]*?return v_flex\(\)([\s\S]*?)\.overflow_hidden\(\)/.exec(
    hostCardSrc,
  );
  assert.ok(hostCardRoot, "renderHostCard root v_flex() not found");
  assert.ok(
    hostCardRoot[1].includes(".flex_none()"),
    "renderHostCard root must include .flex_none() so Taffy never squashes cards in scroll viewports",
  );

  const embeddedBarRoot = /export function renderEmbeddedToolbar[\s\S]*?return h_flex\(\)([\s\S]*?)\.child\(/.exec(
    hostCardSrc,
  );
  assert.ok(embeddedBarRoot, "renderEmbeddedToolbar root h_flex() not found");
  assert.ok(
    embeddedBarRoot[1].includes(".flex_none()"),
    "renderEmbeddedToolbar root must include .flex_none() so it never shrinks in scroll viewports",
  );

  assert.ok(
    mainSrc.includes('Scrollbar.vertical("agy-auto-resume-body").mode("always").absolute().inset_0()'),
    'main.js must use Scrollbar.vertical("agy-auto-resume-body").mode("always")',
  );

  const scrollBodyBlock =
    /\.id\("agy-auto-resume-body"\)[\s\S]*?\.overflow_y_scroll\(\)[\s\S]*?\.child\(\s*v_flex\(\)([\s\S]*?)\.children\(/.exec(
      mainSrc,
    );
  assert.ok(scrollBodyBlock, "main.js agy-auto-resume-body must wrap contents in a v_flex() child");
  assert.ok(
    scrollBodyBlock[1].includes(".flex_none()"),
    "main.js scroll body inner wrapper must include .flex_none() so content overflows cleanly instead of shrinking",
  );
});

test("view lifecycle hygiene: main.js delegates machine tracking to controller, prunes manualExpanded, tracks/cancels spawned action tasks on close, and omits dead onChange", () => {
  const mainSrc = readFileSync(`${modDir}main.js`, "utf8");
  const hostCardSrc = readFileSync(`${modDir}host-card.js`, "utf8");

  assert.ok(!/\bonChange\b/.test(mainSrc), "main.js must not pass dead onChange port");
  assert.ok(!/\bdiscoverMachines\b/.test(mainSrc), "main.js must not import or call discoverMachines directly");
  assert.ok(!/\blastMachineSignature\b/.test(mainSrc), "main.js must not maintain separate machine signature state");
  assert.ok(!/\breadMachineSignature\b/.test(mainSrc), "main.js must not maintain duplicate readMachineSignature helper");
  assert.ok(mainSrc.includes("this.controller.syncMachines()"), "main.js must delegate machine sync to controller.syncMachines()");
  assert.ok(mainSrc.includes("pruneManualExpanded("), "main.js must prune stale manualExpanded entries");

  // Spawned action tasks are tracked, guarded against unhandled rejections, and cancelled on close(cx).
  const runActionBlock = /runAction\([\s\S]*?\n  \}/.exec(mainSrc);
  assert.ok(runActionBlock, "main.js runAction method not found");
  assert.ok(runActionBlock[0].includes("this.actionTasks"), "runAction must track active spawned tasks in actionTasks");
  assert.ok(runActionBlock[0].includes("catch"), "runAction must catch rejections from spawned async actions");
  assert.ok(runActionBlock[0].includes("finally"), "runAction must untrack settled tasks in finally");

  const closeBlock = /async close\([\s\S]*?\n  \}/.exec(mainSrc);
  assert.ok(closeBlock, "main.js close method not found");
  assert.ok(closeBlock[0].includes("this.actionTasks"), "close(cx) must cancel tracked actionTasks");

  // host-card.js never forces isManualOpen true via recovery.error (toggle link is suppressed by projection).
  assert.ok(
    !/manualExpanded\?\.has\(hostKey\)\s*\|\|\s*recovery\.error/.test(hostCardSrc),
    "host-card.js must not OR recovery.error into manualExpanded toggle state",
  );
});
