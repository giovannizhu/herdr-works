import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  HOOK_INSTALL_COMMAND,
  INSTALL_COMMAND,
  UPGRADE_COMMAND,
  WINDOWS_HOOK_INSTALL_COMMAND,
  WINDOWS_INSTALL_COMMAND,
  createHostTarget,
  parseStatusSnapshot,
} from "../mods/agy-auto-resume/core/protocol.js";
import {
  HOST_STATES,
  projectHostCard,
  projectPanelShell,
  projectResumeEntry,
  pruneManualExpanded,
  summarizeHosts,
} from "../mods/agy-auto-resume/core/host-projection.js";
import {
  STATUS_POLL_INTERVAL_MS,
  createAutoResumeController,
  deriveHostDomainState,
  discoverMachines,
  shouldPollStatus,
  shouldTickCountdown,
} from "../mods/agy-auto-resume/core/controller.js";
import { createTranslator, localizeMessage } from "../mods/agy-auto-resume/core/i18n.js";

// Core modules emit i18n message descriptors; assert on their English rendering.
const en = (value) => localizeMessage("en", value);

const fixturesDir = fileURLToPath(new URL("./fixtures/", import.meta.url));
const fixtureText = (name) => readFileSync(`${fixturesDir}${name}.json`, "utf8");
const fixtureObj = (name) => JSON.parse(fixtureText(name));

const BASE_NOW = Date.parse("2026-04-01T10:00:00Z");

function domainFromFixture(
  name,
  {
    machine = null,
    executable = "herdr-agy-resume",
    platform = "macos",
    wsl = false,
    modVersion,
    expectedBinaryVersion,
    busy = null,
    actionError = null,
    mutatePayload = null,
  } = {},
) {
  const target = createHostTarget({ machine, platform, wsl });
  const payload = fixtureObj(name);
  if (mutatePayload) mutatePayload(payload);
  const snapshot = parseStatusSnapshot(payload, { target, executable, modVersion, expectedBinaryVersion });
  return deriveHostDomainState({ target, layout: "ready", probe: { kind: "snapshot", snapshot }, busy, actionError });
}

// --- Standalone vs Embedded Shell Projection ---------------------------------

test("projectPanelShell suppresses outer header/chrome when embedded in Arbor Settings", () => {
  assert.deepEqual(projectPanelShell({ embedded: true, overlayMode: "arbor-settings-tab", overlay: "ov-1" }), {
    embedded: true, showHeader: false, showClose: false, showOuterChrome: false, canEscapeClose: false,
  });
  assert.deepEqual(projectPanelShell({ overlay: "ov-2" }), {
    embedded: false, showHeader: true, showClose: true, showOuterChrome: true, canEscapeClose: true,
  });
  assert.deepEqual(projectPanelShell({}), {
    embedded: false, showHeader: true, showClose: false, showOuterChrome: true, canEscapeClose: false,
  });
});

// --- Discriminated Card Projection Across All 8 Host States ------------------

test("projectHostCard projects discriminated slots cleanly across the entire HOST_STATES catalog with zero dead fields", () => {
  const cardsByState = {
    loading: projectHostCard(
      deriveHostDomainState({ target: createHostTarget({ machine: "vps" }), layout: "loading", probe: null }),
      { nowMs: BASE_NOW },
    ),
    offline: projectHostCard(
      deriveHostDomainState({ target: createHostTarget({ machine: "sleeping-mac" }), layout: "unavailable", probe: null }),
      { nowMs: BASE_NOW },
    ),
    not_installed: projectHostCard(
      deriveHostDomainState({ target: createHostTarget({ machine: "new-box" }), layout: "ready", probe: { kind: "missing", error: "ENOENT" } }),
      { nowMs: BASE_NOW },
    ),
    setup_incomplete: projectHostCard(
      domainFromFixture("status-hook-missing", { machine: null, executable: "/Users/alice/.local/bin/herdr-agy-resume" }),
      { nowMs: BASE_NOW },
    ),
    incompatible: projectHostCard(
      domainFromFixture("status-running-empty", {
        machine: "old-box",
        executable: ".local/bin/herdr-agy-resume",
        mutatePayload: (p) => { p.protocolVersion = 0; },
      }),
      { nowMs: BASE_NOW },
    ),
    disabled: projectHostCard(domainFromFixture("status-disabled", { machine: "vps" }), { nowMs: BASE_NOW, utc: true }),
    ready_empty: projectHostCard(domainFromFixture("status-running-empty", { machine: "vps" }), { nowMs: BASE_NOW, utc: true }),
    ready_queued: projectHostCard(domainFromFixture("status-running-queued", { machine: null }), { nowMs: BASE_NOW, utc: true }),
  };

  // Catalog invariant across every state in HOST_STATES.
  for (const state of HOST_STATES) {
    const card = cardsByState[state];
    assert.equal(card.state, state, `expected card for ${state}`);
    assert.equal("hookMissing" in card, false, `${state}: dead hookMissing must not exist`);
    assert.equal("daemonStopped" in card, false, `${state}: dead daemonStopped must not exist`);
    assert.equal("daemonVersionLabel" in card, false, `${state}: dead daemonVersionLabel must not exist`);
    assert.ok(card.badge && typeof card.badge.label === "string", `${state}: badge slot required`);
    assert.ok(["none", "caption", "queue"].includes(card.body.kind), `${state}: valid discriminated body kind`);

    const isConfigured = state === "disabled" || state === "ready_empty" || state === "ready_queued";
    assert.equal(
      card.headerAction?.kind === "configured",
      isConfigured,
      `${state}: configured toggle headerAction must appear only on configured hosts`,
    );
    if (!isConfigured && state !== "offline") {
      assert.equal(card.body.kind, "none", `${state}: non-configured guidance/loading card must not show empty caption`);
    }
  }

  // Ready with queued entries (including multi-day 7d+, retry badge, notices)
  const queued = cardsByState.ready_queued;
  assert.equal(queued.label, "Local");
  assert.deepEqual(queued.badge, { label: "Ready", tone: "ready", icon: "check" });
  assert.deepEqual(queued.subline, { kind: "meta", versionLabel: "v0.1.0", queueCountLabel: "3 waiting", hint: "" });
  assert.deepEqual(queued.headerAction, {
    kind: "configured",
    toggle: { enabled: true, interactive: true },
    updateButton: null,
  });
  assert.equal(queued.body.kind, "queue");
  assert.equal(queued.body.canCancel, true);
  assert.deepEqual(
    queued.body.entries.map((e) => [e.terminalId, e.countdown, e.targetTime, e.retryLabel]),
    [
      ["t84", "3m 00s", "10:03", "Retry 2/3"],
      ["t80", "2h 20m", "12:20", ""],
      ["t91", "7d 4h", "Apr 8, 14:30", ""],
    ],
  );
  assert.deepEqual(queued.notices, [
    { terminalId: "t72", message: "auto-resume paused after 3 consecutive failures" },
  ]);

  // Ready empty & disabled captions
  assert.deepEqual(cardsByState.ready_empty.body, {
    kind: "caption",
    text: "Watching Antigravity sessions — nothing rate-limited right now.",
  });
  assert.deepEqual(cardsByState.disabled.badge, { label: "Paused", tone: "muted", icon: null });
  assert.deepEqual(cardsByState.disabled.headerAction.toggle, { enabled: false, interactive: true });
  assert.deepEqual(cardsByState.disabled.body, {
    kind: "caption",
    text: "Paused on this machine. Turn on to watch Antigravity sessions.",
  });

  // Not installed recovery slot
  const missing = cardsByState.not_installed;
  assert.deepEqual(missing.badge, { label: "Not installed", tone: "muted", icon: null });
  assert.equal(missing.headerAction.kind, "button");
  assert.equal(missing.headerAction.action, "install");
  assert.equal(missing.headerAction.disabled, false);
  assert.equal(missing.recovery.command, INSTALL_COMMAND);
  assert.equal(missing.recovery.allowManualToggle, true);
  assert.match(missing.recovery.description, /background service and Antigravity hook/i);

  // Offline vs Timeout vs Error retry button descriptors
  assert.equal(cardsByState.offline.headerAction, null);
  assert.equal(cardsByState.offline.recovery, null);

  const timedOut = projectHostCard(
    deriveHostDomainState({
      target: createHostTarget({ machine: "slow-vps" }),
      layout: "ready",
      probe: { kind: "timeout", error: "took longer than 10 s" },
    }),
    { nowMs: BASE_NOW },
  );
  assert.deepEqual(timedOut.badge, { label: "Timed out", tone: "muted", icon: null });
  assert.equal(timedOut.headerAction.action, "retry");
  assert.equal(timedOut.headerAction.disabled, false);

  const errored = projectHostCard(
    deriveHostDomainState({
      target: createHostTarget({ machine: "bad-vps" }),
      layout: "ready",
      probe: { kind: "error", error: "permission denied" },
    }),
    { nowMs: BASE_NOW },
  );
  assert.deepEqual(errored.badge, { label: "Error", tone: "error", icon: null });
  assert.equal(errored.headerAction.action, "retry");
  assert.equal(errored.body.text, "permission denied");

  // Incompatible older host vs newer host (older mod)
  assert.deepEqual(cardsByState.incompatible.badge, { label: "Update needed", tone: "warning", icon: null });
  assert.equal(cardsByState.incompatible.headerAction.action, "update");
  assert.equal(cardsByState.incompatible.recovery.command, UPGRADE_COMMAND);
  assert.equal(cardsByState.incompatible.recovery.allowManualToggle, true);

  const modOlder = projectHostCard(
    domainFromFixture("status-running-queued", {
      machine: "vps",
      mutatePayload: (p) => {
        p.protocolVersion = 2;
        p.daemon.protocolVersion = 2;
      },
    }),
    { nowMs: BASE_NOW },
  );
  assert.equal(modOlder.state, "incompatible");
  assert.equal(modOlder.headerAction, null);
  assert.equal(modOlder.recovery.command, "");
  assert.equal(modOlder.recovery.allowManualToggle, false);
  assert.match(modOlder.recovery.description, /protocol v2/i);
});

test("projectHostCard projects all 3 setup_incomplete variants, restartStrip, minor skew, and busy descriptors", () => {
  const hookMissing = projectHostCard(
    domainFromFixture("status-hook-missing", { machine: null, executable: "/Users/alice/.local/bin/herdr-agy-resume" }),
    { nowMs: BASE_NOW },
  );
  assert.equal(hookMissing.state, "setup_incomplete");
  assert.equal(hookMissing.headerAction.action, "setup");
  assert.equal(hookMissing.headerAction.label, "Complete setup");
  assert.equal(hookMissing.recovery.allowManualToggle, false);
  assert.equal(hookMissing.recovery.command, "/Users/alice/.local/bin/herdr-agy-resume install");
  assert.equal(
    hookMissing.recovery.description,
    "Antigravity hook isn't registered yet. Complete setup to start watching sessions.",
  );

  const daemonStopped = projectHostCard(
    domainFromFixture("status-daemon-stopped", { machine: "vps", executable: ".local/bin/herdr-agy-resume" }),
    { nowMs: BASE_NOW },
  );
  assert.equal(daemonStopped.recovery.description, "Background service is stopped. Complete setup to start watching sessions.");
  assert.equal(daemonStopped.recovery.command, "~/.local/bin/herdr-agy-resume install");

  const bothMissing = projectHostCard(
    domainFromFixture("status-stopped-no-hook", { machine: null, executable: "herdr-agy-resume" }),
    { nowMs: BASE_NOW },
  );
  assert.equal(bothMissing.recovery.description, "Registers the Antigravity hook and starts the background service.");
  assert.equal(bothMissing.recovery.command, HOOK_INSTALL_COMMAND);

  // Restart strip (idle vs busy — host-card.js never needs busyAction checks)
  const restartIdle = projectHostCard(
    domainFromFixture("status-restart-required", { machine: "vps", modVersion: "0.2.0", expectedBinaryVersion: "0.2.0" }),
    { nowMs: BASE_NOW },
  );
  assert.equal(restartIdle.restartStrip.note, "Updated to v0.2.0 — restart service to apply.");
  assert.deepEqual(restartIdle.restartStrip.button, {
    kind: "button", action: "restart", idPrefix: "restart", label: "Restart", variant: "secondary", busy: false, disabled: false,
  });

  const restartBusy = projectHostCard(
    domainFromFixture("status-restart-required", {
      machine: "vps", modVersion: "0.2.0", expectedBinaryVersion: "0.2.0",
      busy: { action: "restart", detail: "Restarting service…" },
    }),
    { nowMs: BASE_NOW },
  );
  assert.deepEqual(restartBusy.subline, { kind: "busy", text: "Restarting service…" });
  assert.deepEqual(restartBusy.restartStrip.button, {
    kind: "button", action: "restart", idPrefix: "restart", label: "Restarting…", variant: "secondary", busy: true, disabled: true,
  });
  assert.equal(restartBusy.headerAction.toggle.interactive, false);

  // Minor skew on configured host surfaces secondary update button + fallback command on error
  const skew = projectHostCard(
    domainFromFixture("status-running-queued", {
      machine: "vps", modVersion: "0.2.0", expectedBinaryVersion: "0.2.0",
      actionError: { message: "download failed", manualCommand: "" },
    }),
    { nowMs: BASE_NOW },
  );
  assert.equal(skew.headerAction.updateButton.action, "update");
  assert.equal(skew.headerAction.updateButton.variant, "secondary");
  assert.deepEqual(skew.recovery, {
    description: "", error: "download failed", command: UPGRADE_COMMAND, commandKind: "upgrade", allowManualToggle: false,
  });
});

test("projectResumeEntry and projectHostCard own folder basename, title/folder deduplication, and host retryCap in one path", () => {
  // Custom host retryCap flows from parsed domain snapshot through projectHostCard.
  const customCapCard = projectHostCard(
    domainFromFixture("status-running-queued", {
      machine: "vps",
      mutatePayload: (p) => {
        p.config.retryCap = 5;
        p.queue[0].title = "billing-api";
        p.queue[0].where = "/Users/dev/projects/billing-api/";
        p.queue[1].title = "";
        p.queue[1].where = "";
        p.queue[1].cwd = "C:\\Users\\alice\\work\\my-app\\";
        p.queue[2].title = "";
        p.queue[2].where = "";
        p.queue[2].cwd = "";
      },
    }),
    { nowMs: BASE_NOW, utc: true },
  );
  assert.equal(customCapCard.body.kind, "queue");
  assert.deepEqual(
    customCapCard.body.entries.map((e) => [e.terminalId, e.title, e.folder, e.retryLabel]),
    [
      ["t84", "billing-api", "", "Retry 2/5"],
      ["t80", "my-app", "", ""],
      ["t91", "t91", "", ""],
    ],
  );

  // Zero retryCap omits cap denominator; translator localizes retry badge and untitled fallback.
  const uncappedCard = projectHostCard(
    domainFromFixture("status-running-queued", {
      machine: "vps",
      mutatePayload: (p) => {
        p.config.retryCap = 0;
      },
    }),
    { nowMs: BASE_NOW, utc: true, tr: createTranslator("zh-CN") },
  );
  assert.equal(uncappedCard.body.entries[0].retryLabel, "第 2 次重试");

  const untitled = projectResumeEntry(
    { terminalId: "", title: "", where: "", attempt: 2.9, resumeAt: "2026-04-01T10:03:00Z" },
    { nowMs: BASE_NOW, retryCap: 4, tr: createTranslator("ja") },
  );
  assert.equal(untitled.title, "セッション");
  assert.equal(untitled.attempt, 2);
  assert.equal(untitled.retryLabel, "再試行 2/4");

  // Duck-typed pre-normalized retryLabel must never shadow live retryCap or folder deduplication.
  const ignoredStalePreNormalized = projectResumeEntry(
    {
      terminalId: "t1",
      title: "my-app",
      where: "/Users/dev/projects/my-app",
      folder: "stale-folder",
      attempt: 2,
      retryLabel: "Stale 1/1",
      resumeAt: "2026-04-01T10:03:00Z",
    },
    { nowMs: BASE_NOW, retryCap: 5 },
  );
  assert.equal(ignoredStalePreNormalized.title, "my-app");
  assert.equal(ignoredStalePreNormalized.folder, "");
  assert.equal(ignoredStalePreNormalized.retryLabel, "Retry 2/5");
});

test("1-second countdown ticks recompute only countdown/targetTime from parsed domain state without invoking JSON.parse", async () => {
  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => [{ name: null, layout: "ready" }],
    exec: async () => ({ code: 0, stdout: fixtureText("status-running-queued"), stderr: "" }),
  });

  await controller.refresh();

  // Spy on JSON.parse during countdown tick checks and card re-projection.
  const origParse = JSON.parse;
  let parseCount = 0;
  JSON.parse = (...args) => {
    parseCount += 1;
    return origParse(...args);
  };

  try {
    const state = controller.getState();
    assert.equal(shouldTickCountdown({ window: { visible: true }, hosts: state.hosts }), true);

    const cardT0 = projectHostCard(state.hosts[0], { nowMs: BASE_NOW, utc: true });
    const cardT1 = projectHostCard(state.hosts[0], { nowMs: BASE_NOW + 1_000, utc: true });
    assert.equal(cardT0.body.entries[0].countdown, "3m 00s");
    assert.equal(cardT1.body.entries[0].countdown, "2m 59s");
    assert.equal(parseCount, 0, "1-second ticks must never re-run JSON.parse");
  } finally {
    JSON.parse = origParse;
  }
});

test("summarizeHosts produces compact live toolbar summaries", () => {
  assert.equal(summarizeHosts([{ state: "loading" }]), "Checking…");
  assert.equal(summarizeHosts([{ state: "ready_empty" }]), "1 ready");
  assert.equal(
    summarizeHosts([{ state: "ready_queued" }, { state: "not_installed" }]),
    "1 ready · 1 not installed",
  );
  assert.equal(
    summarizeHosts([
      { state: "ready_empty" },
      { state: "ready_queued" },
      { state: "disabled" },
      { state: "setup_incomplete" },
      { state: "offline" },
    ]),
    "2 ready · 1 paused · 1 setup needed · 1 offline",
  );
});

// --- Multi-Machine Controller: Discovery, Cross-Seam Full-Status, & Hygiene --

test("discoverMachines puts Local first and deduplicates remote hosts", () => {
  const list = discoverMachines([
    { name: "vps-east", layout: "ready" },
    { name: null, layout: "ready" },
    { name: "vps-west", layout: "unavailable" },
    { name: "vps-east", layout: "ready" },
  ]);
  assert.deepEqual(
    list.map((m) => [m.key, m.name, m.layout]),
    [
      ["local", null, "ready"],
      ["vps-east", "vps-east", "ready"],
      ["vps-west", "vps-west", "unavailable"],
    ],
  );
});

test("controller probes concurrently, caches executables via gateway, and mutates with zero extra round-trips", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const execCalls = [];

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => [
      { name: null, layout: "ready" },
      { name: "prod-vps", layout: "ready" },
      { name: "offline-box", layout: "unavailable" },
    ],
    exec: async (cmd, args, opts) => {
      execCalls.push({ cmd, args, opts });
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;

      if (!opts?.on) {
        return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      }
      if (opts.on === "prod-vps") {
        if (args[0] === "status") {
          if (cmd === "herdr-agy-resume") {
            throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
          }
          return { code: 0, stdout: fixtureText("status-running-queued"), stderr: "" };
        }
        if (args[0] === "cancel") return { code: 0, stdout: fixtureText("cancel"), stderr: "" };
        if (args[0] === "disable") return { code: 0, stdout: fixtureText("disable"), stderr: "" };
        if (args[0] === "enable") return { code: 0, stdout: fixtureText("enable"), stderr: "" };
      }
      throw new Error("unexpected call");
    },
  });

  await controller.refresh();
  const state = controller.getState();

  assert.equal(maxInFlight, 2, "local and ready remote machines are probed concurrently");
  assert.equal(state.hosts.length, 3);
  assert.equal(state.hosts[0].state, "ready_empty");
  assert.equal(state.hosts[1].state, "ready_queued");
  assert.equal(state.hosts[2].state, "offline");
  assert.ok(!execCalls.some((c) => c.opts?.on === "offline-box"), "unavailable machines are not probed");

  execCalls.length = 0;
  await controller.cancelIncident("prod-vps", "t84");
  assert.equal(execCalls.length, 1, "cancel applies full status directly with zero extra status round-trip");
  assert.equal(execCalls[0].cmd, ".local/bin/herdr-agy-resume");
  assert.deepEqual(execCalls[0].args, ["cancel", "t84", "--json"]);
  assert.equal(execCalls[0].opts.on, "prod-vps");
  assert.deepEqual(
    controller.getState().hosts[1].snapshot.queue.map((e) => e.terminalId),
    ["t80", "t91"],
  );

  await controller.toggleHost("prod-vps", false);
  assert.equal(controller.getState().hosts[1].state, "disabled");
  assert.equal(controller.getState().hosts[0].snapshot.enabled, true, "Local Host Toggle stays independent");

  await controller.toggleHost("prod-vps", true);
  assert.equal(controller.getState().hosts[1].snapshot.enabled, true);
});

test("controller applies full status from install/daemon restart with zero extra round-trip, and falls back to re-probe on legacy partial payloads", async () => {
  // 1) Updated daemon binary: install --json and daemon restart --json return full status fields -> ZERO re-probe!
  const fullCalls = [];
  const fullController = createAutoResumeController({
    home: () => "/Users/alice", props: () => ({}), now: () => BASE_NOW,
    machines: () => [{ name: "vps", layout: "ready" }],
    exec: async (_cmd, args, opts) => {
      if (!opts?.on) return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      fullCalls.push(args);
      if (args[0] === "status") return { code: 0, stdout: fixtureText("status-stopped-no-hook"), stderr: "" };
      if (args[0] === "install") {
        return {
          code: 0,
          stdout: JSON.stringify({ ...fixtureObj("status-restart-required"), command: "install", service: { backend: "systemd", installed: true } }),
          stderr: "",
        };
      }
      if (args[0] === "daemon" && args[1] === "restart") {
        return {
          code: 0,
          stdout: JSON.stringify({ ...fixtureObj("status-running-empty"), command: "daemon restart", service: { backend: "systemd", installed: true, restarted: true } }),
          stderr: "",
        };
      }
      throw new Error(`unexpected ${args}`);
    },
  });

  await fullController.refresh();
  assert.equal(fullController.getState().hosts[1].state, "setup_incomplete");

  fullCalls.length = 0;
  await fullController.completeSetup("vps");
  assert.deepEqual(fullCalls, [["install", "--json"]], "full-status install skips extra SSH status round-trip");
  assert.equal(fullController.getState().hosts[1].state, "ready_empty");
  assert.equal(fullController.getState().hosts[1].capabilities.canRestartDaemon, true);

  fullCalls.length = 0;
  await fullController.restartDaemon("vps");
  assert.deepEqual(fullCalls, [["daemon", "restart", "--json"]], "full-status daemon restart skips extra SSH status round-trip");
  assert.equal(fullController.getState().hosts[1].capabilities.canRestartDaemon, false);

  // 2) Legacy daemon binary: partial install & daemon restart payloads fall back to immediate status re-probe.
  const legacyCalls = [];
  let setupDone = false;
  let restartRequired = false;
  let timedOutOnce = true;

  const legacyController = createAutoResumeController({
    home: () => "/Users/alice", props: () => ({}), now: () => BASE_NOW,
    machines: () => [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }],
    exec: async (_cmd, args, opts) => {
      legacyCalls.push({ on: opts?.on ?? null, args });
      if (!opts?.on) {
        if (args[0] === "status") {
          if (!setupDone) return { code: 0, stdout: fixtureText("status-stopped-no-hook"), stderr: "" };
          if (restartRequired) return { code: 0, stdout: fixtureText("status-restart-required"), stderr: "" };
          return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
        }
        if (args[0] === "install") {
          setupDone = true;
          restartRequired = true;
          return { code: 0, stdout: JSON.stringify({ ok: true, command: "install" }), stderr: "" };
        }
        if (args[0] === "daemon" && args[1] === "restart") {
          restartRequired = false;
          return { code: 0, stdout: fixtureText("daemon-restart"), stderr: "" };
        }
      }
      if (opts?.on === "vps") {
        if (timedOutOnce) {
          timedOutOnce = false;
          throw new Error("`herdr.exec`: herdr-agy-resume took longer than 10 s and was stopped");
        }
        return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      }
      throw new Error(`unexpected ${args}`);
    },
  });

  await legacyController.refresh();
  assert.equal(legacyController.getState().hosts[0].state, "setup_incomplete");
  assert.equal(legacyController.getState().hosts[1].capabilities.canRetry, true);

  legacyCalls.length = 0;
  await legacyController.completeSetup("local");
  assert.deepEqual(legacyCalls.map((c) => c.args), [["install", "--json"], ["status", "--json"]]);
  assert.equal(legacyController.getState().hosts[0].capabilities.canRestartDaemon, true);

  legacyCalls.length = 0;
  await legacyController.restartDaemon("local");
  assert.deepEqual(legacyCalls.map((c) => c.args), [["daemon", "restart", "--json"], ["status", "--json"]]);
  assert.equal(legacyController.getState().hosts[0].capabilities.canRestartDaemon, false);

  await legacyController.retryHost("vps");
  assert.equal(legacyController.getState().hosts[1].state, "ready_empty");
});

test("controller runs one-click installHost with live busy details, inline full-status shortcut, and clearActionError", async () => {
  const observedSteps = [];
  let failNextInstall = true;
  let postInstallProbeCount = 0;

  const controller = createAutoResumeController({
    home: () => "/Users/alice", appHome: () => "/Users/alice/.config/herdr-app", props: () => ({}), now: () => BASE_NOW,
    machines: () => [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }],
    exec: async (_cmd, _args, opts) => {
      if (!opts?.on) return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      postInstallProbeCount += 1;
      throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
    },
    installHost: async ({ machine, localExecutable, onStep }) => {
      assert.equal(machine, "vps");
      assert.equal(localExecutable, "herdr-agy-resume");
      onStep("Building for linux/amd64…");
      onStep("Uploading to vps…");
      if (failNextInstall) {
        failNextInstall = false;
        return { ok: false, error: "Binary installed, but setup failed", manualCommand: "~/.local/bin/herdr-agy-resume install" };
      }
      onStep("Configuring hook & service…");
      return {
        ok: true,
        executable: ".local/bin/herdr-agy-resume",
        strategy: "local_source",
        payload: { ...fixtureObj("status-running-empty"), command: "install" },
      };
    },
  });

  await controller.refresh();
  assert.equal(controller.getState().hosts[1].state, "not_installed");
  assert.equal(controller.getState().hosts[1].capabilities.canInstall, true);
  assert.equal(projectHostCard(controller.getState().hosts[1], { nowMs: BASE_NOW }).recovery.command, INSTALL_COMMAND);

  // First attempt fails -> surfaces concrete error AND custom recovery manualCommand.
  await controller.installHost("vps", {
    onProgress: () => {
      const h = controller.getState().hosts[1];
      if (h.busy?.detail) observedSteps.push(en(h.busy.detail));
    },
  });
  assert.equal(controller.getState().hosts[1].state, "not_installed");
  assert.match(en(controller.getState().hosts[1].actionError), /setup failed/i);
  assert.equal(
    projectHostCard(controller.getState().hosts[1], { nowMs: BASE_NOW }).recovery.command,
    "~/.local/bin/herdr-agy-resume install",
  );
  assert.ok(observedSteps.includes("Building for linux/amd64…"));
  assert.ok(observedSteps.includes("Uploading to vps…"));

  // Dismiss error -> resets custom recovery manualCommand back to HostTarget default.
  controller.clearActionError("vps");
  assert.equal(en(controller.getState().hosts[1].actionError), "");
  assert.equal(projectHostCard(controller.getState().hosts[1], { nowMs: BASE_NOW }).recovery.command, INSTALL_COMMAND);

  // Second attempt returns full status payload -> applies snapshot with zero extra probe!
  postInstallProbeCount = 0;
  await controller.installHost("vps");
  assert.equal(postInstallProbeCount, 0, "inline full status payload from installer eliminates post-install probe");
  assert.equal(controller.getState().hosts[1].state, "ready_empty");
  assert.equal(en(controller.getState().hosts[1].actionError), "");
});

test("controller refuses mutating commands on domain state when host protocol is newer than mod", async () => {
  const mutatingCalls = [];
  const badPayload = fixtureObj("status-running-queued");
  badPayload.protocolVersion = 2;

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => [{ name: null, layout: "ready" }],
    exec: async (_cmd, args) => {
      if (args[0] === "status") {
        return { code: 0, stdout: JSON.stringify(badPayload), stderr: "" };
      }
      mutatingCalls.push(args);
      return { code: 0, stdout: "{}", stderr: "" };
    },
  });

  await controller.refresh();
  assert.equal(controller.getState().hosts[0].state, "incompatible");
  assert.equal(controller.getState().hosts[0].capabilities.canUpdate, false);

  await controller.toggleHost("local", false);
  await controller.cancelIncident("local", "t80");
  await controller.restartDaemon("local");
  await controller.completeSetup("local");
  await controller.installHost("local");
  assert.deepEqual(mutatingCalls, [], "host with newer protocol must stay strictly read-only");
});

test("controller runtime hygiene: refresh resets refreshing on error and prunes removed machines from state and gateway cache", async () => {
  // 1) refresh() try/finally always clears refreshing even if machines() throws.
  let throwMachines = false;
  const throwingController = createAutoResumeController({
    machines: () => {
      if (throwMachines) throw new Error("transient machine list failure");
      return [{ name: null, layout: "ready" }];
    },
    exec: async () => ({ code: 0, stdout: fixtureText("status-running-empty"), stderr: "" }),
  });

  throwMachines = true;
  await assert.rejects(() => throwingController.refresh(), /transient machine list failure/);
  assert.equal(throwingController.getState().refreshing, false, "refreshing must reset in finally block");

  throwMachines = false;
  await throwingController.refresh();
  assert.equal(throwingController.getState().refreshing, false);
  assert.equal(throwingController.getState().hosts[0].state, "ready_empty");

  // 2) Removing a machine prunes its cached executable, probe, and actionError.
  let machineSnapshot = [
    { name: null, layout: "ready" },
    { name: "ephemeral-vps", layout: "ready" },
  ];
  let pathAvailable = false;
  const remoteCmds = [];

  const pruneController = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => machineSnapshot,
    exec: async (cmd, args, opts) => {
      if (!opts?.on) {
        return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      }
      remoteCmds.push({ cmd, args });
      if (cmd === "herdr-agy-resume" && !pathAvailable) {
        throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
      }
      if (args[0] === "status") {
        return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      }
      if (args[0] === "disable") {
        return { code: 0, stdout: fixtureText("disable"), stderr: "" };
      }
      throw new Error(`unexpected ${args}`);
    },
  });

  await pruneController.refresh();
  assert.equal(pruneController.getState().hosts[1].snapshot.executable, ".local/bin/herdr-agy-resume");

  // Remove ephemeral-vps -> pruned from controller and gateway cache.
  machineSnapshot = [{ name: null, layout: "ready" }];
  await pruneController.refresh();
  assert.equal(pruneController.getState().hosts.length, 1);

  // Re-add ephemeral-vps while now in PATH -> mutation must NOT reuse stale .local/bin cache.
  pathAvailable = true;
  machineSnapshot = [
    { name: null, layout: "ready" },
    { name: "ephemeral-vps", layout: "ready" },
  ];
  await pruneController.refresh();
  remoteCmds.length = 0;
  await pruneController.toggleHost("ephemeral-vps", false);
  assert.equal(remoteCmds[0].cmd, "herdr-agy-resume");
});

// --- Visibility-Aware Polling & Countdown Guards -----------------------------

test("visibility-aware polling and domain-state countdown guards pause work when hidden or empty", () => {
  assert.equal(shouldPollStatus({ window: null, refreshing: false, lastRefreshAt: 0, now: 100_000 }), false);
  assert.equal(shouldPollStatus({ window: { visible: false }, refreshing: false, lastRefreshAt: 0, now: 100_000 }), false);
  assert.equal(shouldPollStatus({ window: { visible: true }, refreshing: true, lastRefreshAt: 0, now: 100_000 }), false);
  assert.equal(shouldPollStatus({ window: { visible: true }, refreshing: false, lastRefreshAt: 90_000, now: 90_000 + STATUS_POLL_INTERVAL_MS - 1 }), false);
  assert.equal(shouldPollStatus({ window: { visible: true }, refreshing: false, lastRefreshAt: 90_000, now: 90_000 + STATUS_POLL_INTERVAL_MS }), true);

  const queuedDomain = domainFromFixture("status-running-queued");
  const emptyDomain = domainFromFixture("status-running-empty");
  assert.equal(shouldTickCountdown({ window: { visible: false }, hosts: [queuedDomain] }), false);
  assert.equal(shouldTickCountdown({ window: { visible: true }, hosts: [emptyDomain] }), false);
  assert.equal(shouldTickCountdown({ window: { visible: true }, hosts: [queuedDomain] }), true);
});

test("controller and card projection emit Windows PowerShell commands on native Windows Local, POSIX on Remote Linux, and POSIX on Windows+WSL", async () => {
  const probedLocalCmds = [];
  const probedRemoteCmds = [];
  let capturedInstallOpts = null;

  const winController = createAutoResumeController({
    home: () => "C:\\Users\\alice",
    appHome: () => "C:\\Users\\alice\\AppData\\Roaming\\herdr-app",
    props: () => ({}),
    platform: () => "windows",
    wsl: () => false,
    now: () => BASE_NOW,
    machines: () => [
      { name: null, layout: "ready" },
      { name: "vps", layout: "ready" },
    ],
    exec: async (cmd, _args, opts) => {
      if (!opts?.on) probedLocalCmds.push(cmd);
      else probedRemoteCmds.push(cmd);
      throw new Error(`\`herdr.exec\`: cannot run ${cmd}: program not found`);
    },
    installHost: async (opts) => {
      capturedInstallOpts = opts;
      return { ok: false, error: "install failed" };
    },
  });

  await winController.refresh();
  const winState = winController.getState();

  assert.deepEqual(probedLocalCmds, [
    "herdr-agy-resume.exe",
    "herdr-agy-resume",
    "C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe",
  ]);
  assert.deepEqual(probedRemoteCmds, ["herdr-agy-resume", ".local/bin/herdr-agy-resume"]);
  assert.equal(projectHostCard(winState.hosts[0], { nowMs: BASE_NOW }).recovery.command, WINDOWS_INSTALL_COMMAND);
  assert.equal(projectHostCard(winState.hosts[1], { nowMs: BASE_NOW }).recovery.command, INSTALL_COMMAND);

  await winController.installHost("local");
  assert.equal(capturedInstallOpts.platform, "windows");
  assert.equal(capturedInstallOpts.wsl, false);

  // Native Windows setup_incomplete & incompatible projections derive commands from HostTarget.
  const winSetup = projectHostCard(
    domainFromFixture("status-hook-missing", {
      machine: null, executable: "C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe", platform: "windows", wsl: false,
    }),
    { nowMs: BASE_NOW },
  );
  assert.equal(winSetup.recovery.command, "& 'C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe' install");

  const winSetupBare = projectHostCard(
    domainFromFixture("status-hook-missing", { machine: null, executable: "herdr-agy-resume.exe", platform: "windows", wsl: false }),
    { nowMs: BASE_NOW },
  );
  assert.equal(winSetupBare.recovery.command, WINDOWS_HOOK_INSTALL_COMMAND);

  const winIncompatible = projectHostCard(
    domainFromFixture("status-running-empty", {
      machine: null, executable: "herdr-agy-resume.exe", platform: "windows", wsl: false,
      mutatePayload: (p) => { p.protocolVersion = 0; },
    }),
    { nowMs: BASE_NOW },
  );
  assert.equal(winIncompatible.recovery.command, WINDOWS_INSTALL_COMMAND);

  // Windows + WSL keeps POSIX commands and POSIX executables.
  const wslCmds = [];
  const wslController = createAutoResumeController({
    home: () => "/home/alice", props: () => ({}), platform: () => "windows", wsl: () => "Ubuntu", now: () => BASE_NOW,
    machines: () => [{ name: null, layout: "ready" }],
    exec: async (cmd) => {
      wslCmds.push(cmd);
      throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
    },
  });
  await wslController.refresh();
  assert.deepEqual(wslCmds, ["herdr-agy-resume", "/home/alice/.local/bin/herdr-agy-resume"]);
  assert.equal(projectHostCard(wslController.getState().hosts[0], { nowMs: BASE_NOW }).recovery.command, INSTALL_COMMAND);
});

// --- Concurrency: Per-Host Mutation Epoch Guard ------------------------------

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("slow full refresh never overwrites fresher Host Toggle, Incident cancel, setup, daemon restart, install, or retry mutations", async () => {
  // 1) Host Toggle + Incident cancel while a slow refresh is in flight; unmutated host still updates.
  const slowLocalRefresh = createDeferred();
  const slowRemoteRefresh = createDeferred();
  let refreshRound = 0;

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => [
      { name: null, layout: "ready" },
      { name: "prod-vps", layout: "ready" },
    ],
    exec: async (_cmd, args, opts) => {
      const isRemote = opts?.on === "prod-vps";
      if (args[0] === "status") {
        if (refreshRound === 1) {
          return {
            code: 0,
            stdout: fixtureText(isRemote ? "status-running-queued" : "status-running-queued"),
            stderr: "",
          };
        }
        if (refreshRound === 2) {
          // Slow poll carrying stale pre-mutation snapshots.
          if (isRemote) return slowRemoteRefresh.promise;
          return slowLocalRefresh.promise;
        }
        // Round 3: post-mutation steady refresh.
        return {
          code: 0,
          stdout: fixtureText(isRemote ? "status-running-empty" : "status-disabled"),
          stderr: "",
        };
      }
      if (!isRemote && args[0] === "disable") {
        return { code: 0, stdout: fixtureText("disable"), stderr: "" };
      }
      if (isRemote && args[0] === "cancel") {
        return { code: 0, stdout: fixtureText("cancel"), stderr: "" };
      }
      throw new Error(`unexpected ${args.join(" ")}`);
    },
  });

  refreshRound = 1;
  await controller.refresh();
  assert.equal(controller.getState().hosts[0].state, "ready_queued");
  assert.equal(controller.getState().hosts[1].snapshot.queue.length, 3);

  // Start slow refresh 2 across both hosts.
  refreshRound = 2;
  const slowRefreshPromise = controller.refresh();

  // While slow refresh 2 is in flight, toggle local off and cancel t84 on prod-vps.
  await controller.toggleHost("local", false);
  await controller.cancelIncident("prod-vps", "t84");
  assert.equal(controller.getState().hosts[0].state, "disabled");
  assert.deepEqual(
    controller.getState().hosts[1].snapshot.queue.map((e) => e.terminalId),
    ["t80", "t91"],
  );

  // Now the slow refresh settles with stale pre-mutation snapshots.
  slowLocalRefresh.resolve({ code: 0, stdout: fixtureText("status-running-queued"), stderr: "" });
  slowRemoteRefresh.resolve({ code: 0, stdout: fixtureText("status-running-queued"), stderr: "" });
  await slowRefreshPromise;

  assert.equal(
    controller.getState().hosts[0].state,
    "disabled",
    "stale refresh must not revert Host Toggle",
  );
  assert.deepEqual(
    controller.getState().hosts[1].snapshot.queue.map((e) => e.terminalId),
    ["t80", "t91"],
    "stale refresh must not resurrect cancelled Incident",
  );

  // Subsequent refresh after mutations settled applies fresh snapshots normally.
  refreshRound = 3;
  await controller.refresh();
  assert.equal(controller.getState().hosts[0].state, "disabled");
  assert.equal(controller.getState().hosts[1].state, "ready_empty");
});

test("slow full refresh never overwrites completeSetup, restartDaemon, installHost, retryHost, or clears a fresher actionError", async () => {
  const slowSetupRefresh = createDeferred();
  const slowInstallRefresh = createDeferred();
  const slowRetryRefresh = createDeferred();
  const slowUnmutatedRefresh = createDeferred();
  let slowRound = false;
  let retrySucceeded = false;

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => [
      { name: null, layout: "ready" },
      { name: "setup-box", layout: "ready" },
      { name: "new-box", layout: "ready" },
      { name: "flaky-box", layout: "ready" },
    ],
    exec: async (_cmd, args, opts) => {
      const host = opts?.on ?? "local";
      if (args[0] === "status") {
        if (slowRound) {
          if (host === "local") return slowUnmutatedRefresh.promise;
          if (host === "setup-box") return slowSetupRefresh.promise;
          if (host === "new-box") return slowInstallRefresh.promise;
          if (host === "flaky-box") {
            if (retrySucceeded) {
              return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
            }
            return slowRetryRefresh.promise;
          }
        }
        if (host === "local") return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
        if (host === "setup-box") return { code: 0, stdout: fixtureText("status-stopped-no-hook"), stderr: "" };
        if (host === "new-box") {
          throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
        }
        if (host === "flaky-box") {
          throw new Error("`herdr.exec`: herdr-agy-resume took longer than 10 s and was stopped");
        }
      }
      if (host === "setup-box" && args[0] === "install") {
        return {
          code: 0,
          stdout: JSON.stringify({ ...fixtureObj("status-restart-required"), command: "install" }),
          stderr: "",
        };
      }
      if (host === "setup-box" && args[0] === "daemon" && args[1] === "restart") {
        return {
          code: 0,
          stdout: JSON.stringify({ ...fixtureObj("status-running-empty"), command: "daemon restart" }),
          stderr: "",
        };
      }
      throw new Error(`unexpected ${host} ${args.join(" ")}`);
    },
    installHost: async () => ({
      ok: false,
      error: "download failed on new-box",
      manualCommand: "curl -fsSL https://example.test/install.sh | bash",
    }),
  });

  await controller.refresh();
  assert.equal(controller.getState().hosts[1].state, "setup_incomplete");
  assert.equal(controller.getState().hosts[2].state, "not_installed");
  assert.equal(controller.getState().hosts[3].offlineReason, "timeout");

  // Begin slow refresh across all 4 hosts.
  slowRound = true;
  const slowRefresh = controller.refresh();

  // Mutate setup-box (setup -> restart), fail install on new-box (producing actionError), and retry flaky-box.
  await controller.completeSetup("setup-box");
  assert.equal(controller.getState().hosts[1].capabilities.canRestartDaemon, true);
  await controller.restartDaemon("setup-box");
  assert.equal(controller.getState().hosts[1].capabilities.canRestartDaemon, false);

  await controller.installHost("new-box");
  assert.equal(en(controller.getState().hosts[2].actionError), "download failed on new-box");

  retrySucceeded = true;
  await controller.retryHost("flaky-box");
  assert.equal(controller.getState().hosts[3].state, "ready_empty");

  // Now settle the slow refresh with stale probes (plus an updated snapshot for unmutated local).
  slowUnmutatedRefresh.resolve({ code: 0, stdout: fixtureText("status-running-queued"), stderr: "" });
  slowSetupRefresh.resolve({ code: 0, stdout: fixtureText("status-stopped-no-hook"), stderr: "" });
  slowInstallRefresh.reject(
    new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)"),
  );
  slowRetryRefresh.reject(
    new Error("`herdr.exec`: herdr-agy-resume took longer than 10 s and was stopped"),
  );
  await slowRefresh;

  const hosts = controller.getState().hosts;
  assert.equal(hosts[0].state, "ready_queued", "unmutated host still receives the refresh snapshot");
  assert.equal(hosts[1].state, "ready_empty", "stale refresh must not revert completeSetup + restartDaemon");
  assert.equal(hosts[1].capabilities.canRestartDaemon, false);
  assert.equal(
    en(hosts[2].actionError),
    "download failed on new-box",
    "stale refresh must not clear fresher install actionError",
  );
  assert.equal(hosts[3].state, "ready_empty", "stale refresh must not revert retryHost");
});

test("refresh started while a host mutation is in flight never overwrites the settled mutation or clears its error", async () => {
  const toggleGate = createDeferred();
  const refreshGate = createDeferred();
  let statusCalls = 0;

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => [{ name: null, layout: "ready" }],
    exec: async (_cmd, args) => {
      if (args[0] === "status") {
        statusCalls += 1;
        if (statusCalls === 1) {
          return { code: 0, stdout: fixtureText("status-running-queued"), stderr: "" };
        }
        return refreshGate.promise;
      }
      if (args[0] === "disable") {
        return toggleGate.promise;
      }
      throw new Error(`unexpected ${args.join(" ")}`);
    },
  });

  await controller.refresh();
  assert.equal(controller.getState().hosts[0].state, "ready_queued");

  // Start Host Toggle first, then start a refresh while toggle is still in flight.
  const togglePromise = controller.toggleHost("local", false);
  const refreshPromise = controller.refresh();

  // Toggle finishes BEFORE the refresh settles.
  toggleGate.resolve({ code: 0, stdout: fixtureText("disable"), stderr: "" });
  await togglePromise;
  assert.equal(controller.getState().hosts[0].state, "disabled");

  // Refresh settles afterward with stale enabled snapshot.
  refreshGate.resolve({ code: 0, stdout: fixtureText("status-running-queued"), stderr: "" });
  await refreshPromise;
  assert.equal(
    controller.getState().hosts[0].state,
    "disabled",
    "refresh overlapping an in-flight mutation must not overwrite the settled mutation",
  );
});

// --- Concurrency: Removed-Host Non-Resurrection ------------------------------

test("settling host mutations, retries, and installs never resurrect pruned probe, busy, or error state for removed hosts", async () => {
  let machineSnapshot = [
    { name: null, layout: "ready" },
    { name: "toggle-vps", layout: "ready" },
    { name: "retry-vps", layout: "ready" },
    { name: "install-vps", layout: "ready" },
  ];

  const toggleGate = createDeferred();
  const retryGate = createDeferred();
  const installGate = createDeferred();
  const round3Probe = createDeferred();
  let capturedInstallOnStep = null;
  let round = 1;

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => machineSnapshot,
    exec: async (_cmd, args, opts) => {
      const host = opts?.on ?? "local";
      if (host === "local") {
        return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      }
      if (args[0] === "status") {
        if (round === 1) {
          if (host === "toggle-vps") {
            return { code: 0, stdout: fixtureText("status-running-queued"), stderr: "" };
          }
          if (host === "retry-vps") {
            throw new Error("`herdr.exec`: herdr-agy-resume took longer than 10 s and was stopped");
          }
          if (host === "install-vps") {
            throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
          }
        }
        if (host === "retry-vps" && round === 2) {
          return retryGate.promise;
        }
        return round3Probe.promise;
      }
      if (host === "toggle-vps" && args[0] === "disable") {
        return toggleGate.promise;
      }
      throw new Error(`unexpected ${host} ${args.join(" ")}`);
    },
    installHost: async ({ onStep }) => {
      capturedInstallOnStep = onStep;
      return installGate.promise;
    },
  });

  await controller.refresh();
  assert.equal(controller.getState().hosts.length, 4);

  // Start in-flight toggle, retry, and install across the three remote hosts.
  round = 2;
  const togglePromise = controller.toggleHost("toggle-vps", false);
  const retryPromise = controller.retryHost("retry-vps");
  const installPromise = controller.installHost("install-vps");

  // Remove all three remote hosts via refresh while their actions are still in flight.
  machineSnapshot = [{ name: null, layout: "ready" }];
  await controller.refresh();
  assert.deepEqual(
    controller.getState().hosts.map((h) => h.key),
    ["local"],
  );

  // Now the in-flight installer emits a late step, and all three operations settle (success + error).
  capturedInstallOnStep?.("Late step after removal…");
  toggleGate.resolve({ code: 0, stdout: fixtureText("disable"), stderr: "" });
  retryGate.resolve({ code: 0, stdout: fixtureText("status-running-queued"), stderr: "" });
  installGate.resolve({
    ok: false,
    error: "late install error after removal",
    manualCommand: "curl -fsSL https://example.test/install.sh | bash",
  });
  await Promise.all([togglePromise, retryPromise, installPromise]);

  // Re-add the same host names as ready with a pending probe so getState() immediately
  // exposes any resurrected probe, busy, or actionError state before the new probe finishes.
  round = 3;
  machineSnapshot = [
    { name: null, layout: "ready" },
    { name: "toggle-vps", layout: "ready" },
    { name: "retry-vps", layout: "ready" },
    { name: "install-vps", layout: "ready" },
  ];
  const round3Refresh = controller.refresh();

  const byKey = new Map(controller.getState().hosts.map((h) => [h.key, h]));
  for (const key of ["toggle-vps", "retry-vps", "install-vps"]) {
    const host = byKey.get(key);
    assert.equal(host.state, "loading", `${key}: removed host must not resurrect old probe state`);
    assert.equal(host.snapshot, null, `${key}: removed host must not resurrect old snapshot`);
    assert.equal(host.busy, null, `${key}: removed host must not resurrect busy state`);
    assert.equal(en(host.actionError), "", `${key}: removed host must not resurrect actionError`);
    assert.equal(host.manualCommand, "", `${key}: removed host must not resurrect manualCommand`);
  }

  round3Probe.resolve({ code: 0, stdout: fixtureText("status-running-empty"), stderr: "" });
  await round3Refresh;
});

test("superseded refresh resolving after host removal never resurrects removed host state or cached executable", async () => {
  let machineSnapshot = [
    { name: null, layout: "ready" },
    { name: "ephemeral-vps", layout: "ready" },
  ];
  const staleProbeGate = createDeferred();
  let pathAvailable = false;
  let refreshPhase = 1;
  const toggleCmds = [];

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => machineSnapshot,
    exec: async (cmd, args, opts) => {
      if (!opts?.on) {
        return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      }
      if (args[0] === "status") {
        if (refreshPhase === 1) {
          if (cmd === "herdr-agy-resume") {
            throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
          }
          // Block fallback `.local/bin/herdr-agy-resume` probe from refresh 1.
          return staleProbeGate.promise;
        }
        if (cmd === "herdr-agy-resume" && !pathAvailable) {
          throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
        }
        return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      }
      if (args[0] === "disable") {
        toggleCmds.push(cmd);
        return { code: 0, stdout: fixtureText("disable"), stderr: "" };
      }
      throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
    },
  });

  // Start refresh 1 while ephemeral-vps falls back to `.local/bin/herdr-agy-resume`.
  const supersededRefresh = controller.refresh();

  // Disconnect ephemeral-vps while refresh 1 is in flight; syncMachines() prunes it and refresh 2 advances refreshGen.
  machineSnapshot = [{ name: null, layout: "ready" }];
  assert.equal(controller.syncMachines(), true);
  refreshPhase = 2;
  await controller.refresh();
  assert.deepEqual(
    controller.getState().hosts.map((h) => h.key),
    ["local"],
  );

  // Reconnect ephemeral-vps (now with `herdr-agy-resume` on PATH) and complete refresh 3 before refresh 1 settles.
  pathAvailable = true;
  machineSnapshot = [
    { name: null, layout: "ready" },
    { name: "ephemeral-vps", layout: "ready" },
  ];
  assert.equal(controller.syncMachines(), true);
  refreshPhase = 3;
  await controller.refresh();
  assert.equal(controller.getState().hosts[1].snapshot.executable, "herdr-agy-resume");

  // Now superseded refresh 1 settles with stale `.local/bin/herdr-agy-resume` output.
  staleProbeGate.resolve({ code: 0, stdout: fixtureText("status-disabled"), stderr: "" });
  await supersededRefresh;

  // Neither domain state nor cached executable may be overwritten by the superseded refresh.
  assert.equal(controller.getState().hosts[1].state, "ready_empty");
  await controller.toggleHost("ephemeral-vps", false);
  assert.deepEqual(
    toggleCmds,
    ["herdr-agy-resume"],
    "superseded refresh must not overwrite or resurrect stale cached executable",
  );

  // Also verify superseded refresh resolving while host is still absent leaves no resurrected state on subsequent reconnect.
  const staleAbsentGate = createDeferred();
  let absentPhase = 1;
  let absentMachines = [
    { name: null, layout: "ready" },
    { name: "gone-vps", layout: "ready" },
  ];
  const absentController = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => absentMachines,
    exec: async (cmd, args, opts) => {
      if (!opts?.on) {
        return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
      }
      if (args[0] === "status" && absentPhase === 1) {
        if (cmd === "herdr-agy-resume") {
          throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
        }
        return staleAbsentGate.promise;
      }
      return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
    },
  });

  const refresh1 = absentController.refresh();
  absentMachines = [{ name: null, layout: "ready" }];
  assert.equal(absentController.syncMachines(), true);
  absentPhase = 2;
  await absentController.refresh();
  staleAbsentGate.resolve({ code: 0, stdout: fixtureText("status-running-queued"), stderr: "" });
  await refresh1;
  assert.deepEqual(
    absentController.getState().hosts.map((h) => h.key),
    ["local"],
  );
});

// --- Controller-Owned Machine-List Change Tracking ---------------------------

test("controller owns machine-list change tracking so polls and refresh commands never trigger a duplicate overlapping refresh", async () => {
  let machineSnapshot = [{ name: null, layout: "ready" }];
  const probeGate = createDeferred();
  let statusCalls = 0;

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    machines: () => machineSnapshot,
    exec: async (_cmd, args) => {
      if (args[0] === "status") {
        statusCalls += 1;
        if (statusCalls <= 1) {
          return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
        }
        return probeGate.promise;
      }
      throw new Error(`unexpected ${args.join(" ")}`);
    },
  });

  assert.equal("hasMachinesChanged" in controller, false, "unused hasMachinesChanged export must stay removed");
  assert.equal(controller.syncMachines(), false);

  await controller.refresh();
  assert.equal(statusCalls, 1);

  // A remote host connects right before a periodic poll or refresh command fires.
  machineSnapshot = [
    { name: null, layout: "ready" },
    { name: "eu-vps", layout: "ready" },
  ];

  // Starting refresh() atomically syncs the machine signature before probing settles.
  statusCalls = 0;
  const pollRefresh = controller.refresh();

  // Simulates render(cx) running immediately after pollTask triggers refresh:
  // controller already synced the signature so render must NOT see a pending change.
  assert.equal(controller.syncMachines(), false);

  probeGate.resolve({ code: 0, stdout: fixtureText("status-running-empty"), stderr: "" });
  await pollRefresh;
  assert.equal(statusCalls, 2, "each ready host is probed exactly once (no duplicate concurrent refresh)");

  // Layout transition or disconnect detected by syncMachines() updates hosts immediately and clears the change bit.
  machineSnapshot = [
    { name: null, layout: "ready" },
    { name: "eu-vps", layout: "unavailable" },
  ];
  assert.equal(controller.syncMachines(), true);
  assert.equal(controller.syncMachines(), false);
  assert.equal(controller.getState().hosts[1].state, "offline");

  machineSnapshot = [{ name: null, layout: "ready" }];
  assert.equal(controller.syncMachines(), true);
  assert.deepEqual(
    controller.getState().hosts.map((h) => h.key),
    ["local"],
  );
  assert.equal(controller.syncMachines(), false);
});

// --- Consolidated Host Action Dispatch Seam ----------------------------------

test("controller.runHostAction routes install, update, setup, retry, and restart discriminants directly", async () => {
  const actionsLog = [];
  let retryAttempt = 0;

  const controller = createAutoResumeController({
    home: () => "/Users/alice",
    props: () => ({}),
    now: () => BASE_NOW,
    modVersion: "0.2.0",
    expectedBinaryVersion: "0.2.0",
    machines: () => [
      { name: null, layout: "ready" },
      { name: "new-box", layout: "ready" },
      { name: "setup-box", layout: "ready" },
      { name: "timeout-box", layout: "ready" },
      { name: "old-box", layout: "ready" },
    ],
    exec: async (_cmd, args, opts) => {
      const host = opts?.on ?? "local";
      if (args[0] === "status") {
        if (host === "local") {
          return { code: 0, stdout: fixtureText("status-restart-required"), stderr: "" };
        }
        if (host === "new-box") {
          throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
        }
        if (host === "setup-box") {
          return { code: 0, stdout: fixtureText("status-stopped-no-hook"), stderr: "" };
        }
        if (host === "timeout-box") {
          retryAttempt += 1;
          if (retryAttempt === 1) {
            throw new Error("`herdr.exec`: herdr-agy-resume took longer than 10 s and was stopped");
          }
          actionsLog.push("retry:timeout-box");
          return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
        }
        if (host === "old-box") {
          return { code: 0, stdout: fixtureText("status-running-empty"), stderr: "" };
        }
      }
      if (host === "setup-box" && args[0] === "install") {
        actionsLog.push("setup:setup-box");
        return {
          code: 0,
          stdout: JSON.stringify({ ...fixtureObj("status-running-empty"), command: "install" }),
          stderr: "",
        };
      }
      if (host === "local" && args[0] === "daemon" && args[1] === "restart") {
        actionsLog.push("restart:local");
        return {
          code: 0,
          stdout: JSON.stringify({ ...fixtureObj("status-running-empty"), command: "daemon restart" }),
          stderr: "",
        };
      }
      throw new Error(`unexpected ${host} ${args.join(" ")}`);
    },
    installHost: async ({ machine }) => {
      actionsLog.push(`installHost:${machine}`);
      return {
        ok: true,
        executable: ".local/bin/herdr-agy-resume",
        payload: { ...fixtureObj("status-running-empty"), version: "0.2.0", command: "install" },
      };
    },
  });

  await controller.refresh();

  await controller.runHostAction("install", "new-box");
  await controller.runHostAction("update", "old-box");
  await controller.runHostAction("setup", "setup-box");
  await controller.runHostAction("retry", "timeout-box");
  await controller.runHostAction("restart", "local");
  await controller.runHostAction("unknown_action", "local");

  assert.deepEqual(actionsLog, [
    "installHost:new-box",
    "installHost:old-box",
    "setup:setup-box",
    "retry:timeout-box",
    "restart:local",
  ]);
  for (const host of controller.getState().hosts) {
    assert.equal(host.state, "ready_empty", `${host.key} should settle to ready_empty`);
  }
});

// --- Recovery Error Toggle Suppression & Manual Expansion Pruning ------------

test("projectHostCard suppresses manual-command toggle whenever recovery error forces command open", () => {
  const notInstalledNoErr = projectHostCard(
    deriveHostDomainState({
      target: createHostTarget({ machine: "new-box" }),
      layout: "ready",
      probe: { kind: "missing", error: "ENOENT" },
    }),
    { nowMs: BASE_NOW },
  );
  assert.equal(notInstalledNoErr.recovery.allowManualToggle, true);
  assert.equal(notInstalledNoErr.recovery.error, "");
  assert.equal(notInstalledNoErr.recovery.command, INSTALL_COMMAND);

  const notInstalledWithErr = projectHostCard(
    deriveHostDomainState({
      target: createHostTarget({ machine: "new-box" }),
      layout: "ready",
      probe: { kind: "missing", error: "ENOENT" },
      actionError: { message: "network unreachable", manualCommand: "" },
    }),
    { nowMs: BASE_NOW },
  );
  assert.equal(notInstalledWithErr.recovery.error, "network unreachable");
  assert.equal(notInstalledWithErr.recovery.command, INSTALL_COMMAND);
  assert.equal(
    notInstalledWithErr.recovery.allowManualToggle,
    false,
    "not_installed host with actionError must hide manual toggle link while command is forced open",
  );

  const incompatibleNoErr = projectHostCard(
    domainFromFixture("status-running-empty", {
      machine: "old-box",
      mutatePayload: (p) => { p.protocolVersion = 0; },
    }),
    { nowMs: BASE_NOW },
  );
  assert.equal(incompatibleNoErr.recovery.allowManualToggle, true);

  const incompatibleWithErr = projectHostCard(
    domainFromFixture("status-running-empty", {
      machine: "old-box",
      actionError: { message: "upgrade checksum mismatch", manualCommand: "" },
      mutatePayload: (p) => { p.protocolVersion = 0; },
    }),
    { nowMs: BASE_NOW },
  );
  assert.equal(incompatibleWithErr.recovery.error, "upgrade checksum mismatch");
  assert.equal(incompatibleWithErr.recovery.command, UPGRADE_COMMAND);
  assert.equal(
    incompatibleWithErr.recovery.allowManualToggle,
    false,
    "incompatible host with actionError must hide manual toggle link while command is forced open",
  );
});

test("pruneManualExpanded removes entries for hosts that left or became configured while retaining non-configured hosts", () => {
  const expanded = new Set([
    "removed-box",
    "ready-empty-box",
    "ready-queued-box",
    "disabled-box",
    "not-installed-box",
    "incompatible-box",
    "setup-box",
  ]);
  const hosts = [
    { key: "ready-empty-box", state: "ready_empty" },
    { key: "ready-queued-box", state: "ready_queued" },
    { key: "disabled-box", state: "disabled" },
    { key: "not-installed-box", state: "not_installed" },
    { key: "incompatible-box", state: "incompatible" },
    { key: "setup-box", state: "setup_incomplete" },
  ];

  pruneManualExpanded(expanded, hosts);
  assert.deepEqual(
    [...expanded].sort(),
    ["incompatible-box", "not-installed-box", "setup-box"],
  );
});
