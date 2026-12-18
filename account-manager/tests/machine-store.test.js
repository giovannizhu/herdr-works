// Behavioral tests for the deep Machine Store through the shared Panel Session
// seam (`createPanelSessionHarness`): per-Machine isolation & pinning, offline
// preservation, serialized fresh status refresh, ADR 0004 demand-gated quota
// probing (closed/hidden/checking/TTL/429 backoff), parallel `--source` quota
// probing with persistent older-CLI fallback, explicit executable cache
// invalidation on CLI install/update, and diff-only shared-bridge publication.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATUS_POLL_MS,
  QUOTA_TTL_MS,
  RATE_LIMIT_BACKOFF_MS,
} from "../mods/account-manager/core/panel-session.js";
import {
  LOCAL_MACHINE_KEY,
  machineKey,
  normalizeMachine,
  resolveMachineOptions,
  resolveDefaultMachine,
} from "../mods/account-manager/core/machine-store.js";
import { SHARED_STATE_KEY } from "../mods/account-manager/core/shared-bridge.js";
import { EXPECTED_CLI_VERSION } from "../mods/account-manager/core/contract.js";
import {
  createPanelSessionHarness,
  fixtureJson,
  okJson,
  ran,
} from "./helpers/panel-session-harness.js";

test("canonical Machine identity and option helpers normalize empty strings to local and follow focused then active space", () => {
  assert.equal(normalizeMachine(null), null);
  assert.equal(normalizeMachine(""), null);
  assert.equal(normalizeMachine(undefined), null);
  assert.equal(normalizeMachine("vps"), "vps");

  assert.equal(machineKey(null), LOCAL_MACHINE_KEY);
  assert.equal(machineKey(""), LOCAL_MACHINE_KEY);
  assert.equal(machineKey("vps"), "vps");

  const opts = resolveMachineOptions([
    { name: null, layout: "ready" },
    { name: "vps", layout: "ready" },
    { name: "vps", layout: "loading" },
    { name: "buildbox", layout: "loading" },
  ]);
  assert.deepEqual(
    opts.map((o) => [o.key, o.machine, o.label, o.layout]),
    [
      [LOCAL_MACHINE_KEY, null, "Local", "ready"],
      ["vps", "vps", "vps", "ready"],
      ["buildbox", "buildbox", "buildbox", "loading"],
    ],
  );

  const spaces = [
    { id: "s1", machine: null, active: false },
    { id: "s2", machine: "vps", active: true },
  ];
  assert.equal(resolveDefaultMachine(spaces, { space: "s1" }), null);
  assert.equal(resolveDefaultMachine(spaces, { space: "missing" }), "vps");
  assert.equal(resolveDefaultMachine(spaces, null), "vps");
  assert.equal(resolveDefaultMachine([], null), null);
});

test("ADR 0004: Machine Store never runs quota probes when checking(), hidden, or closed", async () => {
  const h = createPanelSessionHarness();
  const { session, host } = h;
  await session.start();
  const quotaCount = () => h.execCalls.filter((c) => c.args[0] === "quota").length;
  assert.equal(quotaCount(), 1);

  // Hidden window blocks even direct refreshQuota({ force: true }).
  host.setWindow({ visible: false, active: false, platform: "macos" });
  assert.equal(await session.refreshQuota({ force: true }), null);
  assert.equal(quotaCount(), 1, "zero quota probes while window is hidden");

  // checking() blocks both status and quota probes.
  host.setWindow({ visible: true, active: true, platform: "macos" });
  host.setChecking(true);
  const execsBeforeChecking = h.execCalls.length;
  assert.equal(await session.refreshStatus({ fresh: true }), null);
  assert.equal(await session.refreshQuota({ force: true }), null);
  assert.equal(h.execCalls.length, execsBeforeChecking, "zero probes while checking() is true");

  // Closed session blocks quota probes permanently.
  host.setChecking(false);
  session.close();
  assert.equal(await session.refreshQuota({ force: true }), null);
  assert.equal(quotaCount(), 1, "zero quota probes once session is closed");
});

test("CLI update invalidates cached executable through Machine Store so post-update refresh and launch use the new binary", async () => {
  let updated = false;
  let version = "0.0.9";
  let passedLocalExec = null;

  const h = createPanelSessionHarness({
    exec: async (cmd, args) => {
      // Before update: `herdr-accounts` on PATH works and caches `herdr-accounts`.
      // After update: old PATH entry disappears and only `~/.local/bin/herdr-accounts` works.
      if (updated && cmd === "herdr-accounts") {
        throw new Error("cannot run program: ENOENT");
      }
      if (args[0] === "status") {
        const doc = fixtureJson("status-single-default");
        doc.cliVersion = version;
        return okJson(doc);
      }
      if (args[0] === "quota") return ran("quota-single-ok");
      if (args[0] === "use") return ran("use-default");
      throw new Error(`unexpected exec: ${cmd} ${args.join(" ")}`);
    },
    installCli: async ({ localExecutable }) => {
      passedLocalExec = localExecutable;
      updated = true;
      version = EXPECTED_CLI_VERSION;
      return { ok: true, executable: "/Users/dev/.local/bin/herdr-accounts", reported: EXPECTED_CLI_VERSION };
    },
  });
  const { session, cx } = h;

  await session.start();
  assert.equal(session.getSnapshot().install.kind, "outdated");
  assert.equal(session.launchNewTab("default").plan.args.argv[0], "herdr-accounts");

  // Update CLI -> Machine Store invalidates cached `herdr-accounts`, probes candidates, and caches `~/.local/bin/herdr-accounts`.
  session.installCli(cx);
  await h.drain();

  assert.equal(passedLocalExec, null, "local install does not need localExecutable");
  assert.equal(session.getSnapshot().cliState, "ok");
  assert.equal(session.getSnapshot().install.kind, null);
  assert.equal(
    session.launchNewTab("default").plan.args.argv[0],
    "/Users/dev/.local/bin/herdr-accounts",
    "launch uses the newly resolved executable after invalidation",
  );

  // Subsequent mutation reuses the newly cached executable directly (no wasted ENOENT retry).
  h.execCalls.length = 0;
  await session.useAccount("default");
  assert.equal(h.execCalls[0].cmd, "/Users/dev/.local/bin/herdr-accounts");

  session.close();
});

test("post-install verification failure keeps cached executable invalidated so stale binary is never reused", async () => {
  let brokenAfterUpdate = false;
  const h = createPanelSessionHarness({
    exec: async (cmd, args) => {
      if (brokenAfterUpdate) throw new Error("cannot run program: ENOENT");
      if (args[0] === "status") {
        const doc = fixtureJson("status-single-default");
        doc.cliVersion = "0.0.9";
        return okJson(doc);
      }
      if (args[0] === "quota") return ran("quota-single-ok");
      throw new Error(`unexpected exec: ${cmd} ${args.join(" ")}`);
    },
    installCli: async () => {
      brokenAfterUpdate = true;
      return { ok: true, executable: "/Users/dev/.local/bin/herdr-accounts", reported: EXPECTED_CLI_VERSION };
    },
  });
  const { session } = h;
  await session.start();
  assert.equal(session.getSnapshot().install.kind, "outdated");

  const ok = await session.installCli();
  assert.equal(ok, false);
  assert.equal(session.getSnapshot().cliState, "missing");
  // Next non-lookup call probes full candidate list rather than only the stale cached executable.
  h.execCalls.length = 0;
  await session.useAccount("default");
  assert.equal(h.execCalls.length, 2, "invalidated cache tries full candidate list instead of stale single executable");
  session.close();
});

test("multi-Machine store isolates cached state, preserves offline remote cards, and publishes diff-only shared bridge", async () => {
  let vpsOnline = true;
  const h = createPanelSessionHarness({
    spaces: [
      { id: "s1", name: "local", folder: "/Users/dev/app", machine: null, active: true },
      { id: "s2", name: "vps", folder: "/home/dev/api", machine: "vps", active: false },
    ],
    focused: { space: "s1", cwd: "/Users/dev/app" },
    machines: [
      { name: null, layout: "ready" },
      { name: "vps", layout: "ready" },
      { name: "buildbox", layout: "loading" },
    ],
    exec: async (_cmd, args, opts) => {
      if (opts?.on === "vps") {
        if (!vpsOnline) throw new Error("`herdr.exec`: machine vps is unreachable");
        if (args[0] === "status") return ran("status-linux-remote");
        if (args[0] === "quota") return ran("quota-single-ok");
      }
      if (args[0] === "status") return ran("status-multi-healthy");
      if (args[0] === "quota") return ran("quota-healthy-critical");
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  const { session, host } = h;
  await session.start();
  assert.equal(session.getSnapshot().selectedMachine, null);
  assert.equal(session.getSnapshot().cards.length, 3);

  // Pin remote Machine "vps": fetches remote status & quota and publishes both Machines in shared().
  await session.selectMachine("vps");
  const snapVps = session.getSnapshot();
  assert.equal(snapVps.selectedMachine, "vps");
  assert.equal(snapVps.cards.length, 1);
  assert.equal(snapVps.cards[0].email, "remote@example.com");

  const sharedPayload = host.shared(SHARED_STATE_KEY);
  assert.equal(sharedPayload.selectedMachine, "vps");
  assert.ok(sharedPayload.byMachine.local, "local Machine state remains in shared bridge");
  assert.ok(sharedPayload.byMachine.vps, "remote Machine state published to shared bridge");

  // Re-selecting already-pinned "vps" within STATUS_POLL_MS triggers zero extra shared writes or execs.
  const writesBeforeRepin = h.sharedWrites.length;
  const execsBeforeRepin = h.execCalls.length;
  await session.selectMachine("vps");
  assert.equal(h.sharedWrites.length, writesBeforeRepin, "diff-only bridge skips identical selectedMachine write");
  assert.equal(h.execCalls.length, execsBeforeRepin, "fresh Machine skips redundant status probe");

  // Remote Machine becomes unavailable: background tick skips probing & cached cards stay intact.
  vpsOnline = false;
  host.setMachines([
    { name: null, layout: "ready" },
    { name: "vps", layout: "unavailable" },
    { name: "buildbox", layout: "loading" },
  ]);
  h.advance(STATUS_POLL_MS + QUOTA_TTL_MS);
  const execsBeforeOfflineTick = h.execCalls.length;
  await session.tick();
  assert.equal(h.execCalls.length, execsBeforeOfflineTick, "tick does not probe unavailable Machine");
  assert.equal(session.getSnapshot().cards[0].email, "remote@example.com", "cached remote cards survive unavailable layout");

  // Explicit status refresh while offline marks unreachable while preserving cached cards.
  await session.refreshStatus();
  assert.equal(session.getSnapshot().cliState, "unreachable");
  assert.equal(session.getSnapshot().cards.length, 1);
  assert.equal(session.getSnapshot().cards[0].email, "remote@example.com");

  // Loading Machine shows loading without executing CLI.
  const execsBeforeLoading = h.execCalls.length;
  await session.selectMachine("buildbox");
  assert.equal(session.getSnapshot().machineLayout, "loading");
  await session.refreshStatus();
  assert.equal(session.getSnapshot().cliState, "loading");
  assert.equal(h.execCalls.length, execsBeforeLoading, "loading Machine executes zero CLI commands");

  session.close();
});

test("parallel --source quota fallback remembers older CLI per Machine and skips --source on subsequent refreshes", async () => {
  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-magpie-links");
      if (args[0] === "quota" && args.includes("--source")) {
        return okJson(
          { schemaVersion: 1, error: { code: "invalid_argument", message: 'unknown flag "--source"', exitCode: 2 } },
          2,
        );
      }
      if (args[0] === "quota") return ran("quota-magpie-links");
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  const { session } = h;
  await session.start();

  const firstQuotaCalls = h.execCalls.filter((c) => c.args[0] === "quota");
  assert.ok(firstQuotaCalls.some((c) => c.args.includes("--source")), "initial probe tries --source");
  assert.ok(firstQuotaCalls.some((c) => !c.args.includes("--source")), "falls back to plain quota --all");
  assert.equal(session.getSnapshot().cards.find((c) => c.id === "magpie-alpha").quota.balance, "$12.50");

  // Subsequent quota refresh remembers the fallback and goes directly to plain `quota --all --json`.
  h.execCalls.length = 0;
  await session.refreshQuota({ force: true });
  const secondQuotaCalls = h.execCalls.filter((c) => c.args[0] === "quota");
  assert.equal(secondQuotaCalls.length, 1);
  assert.equal(secondQuotaCalls[0].args.includes("--source"), false, "remembers older CLI without retrying --source");

  session.close();
});

test("parallel --source quota repaints fast subscription readings before slow Magpie probe finishes", async () => {
  let releaseMagpie;
  const magpieGate = new Promise((resolve) => {
    releaseMagpie = resolve;
  });
  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-magpie-links");
      if (args[0] === "quota" && args.includes("magpie")) {
        await magpieGate;
        return ran("quota-magpie-links");
      }
      if (args[0] === "quota") return ran("quota-healthy-critical");
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  const { session, cx } = h;
  await session.refreshStatus();

  const notifiesBefore = cx.notifyCount;
  session.refreshAll(cx);
  for (let i = 0; i < 20; i++) await Promise.resolve();

  assert.equal(
    session.getSnapshot().cards.find((c) => c.id === "default").quota.status,
    "ok",
    "subscription reading is visible while Magpie is still in flight",
  );
  assert.ok(cx.notifyCount > notifiesBefore, "callback-scoped progress repainted fast subscription quota");

  releaseMagpie();
  await h.drain();
  assert.equal(session.getSnapshot().cards.find((c) => c.id === "magpie-alpha").quota.balance, "$12.50");
  session.close();
});

test("10-minute 429 backoff skips automatic probes when all accounts are backed off, then resumes after expiry", async () => {
  let phase = 1;
  const quotaForDefault = (fixtureName) => {
    const doc = fixtureJson(fixtureName);
    doc.harnesses.claude.accounts[0].id = "default";
    return okJson(doc);
  };
  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-single-default");
      if (args[0] === "quota") {
        if (phase === 1) return quotaForDefault("quota-single-ok");
        if (phase === 2) return quotaForDefault("quota-single-429");
        return quotaForDefault("quota-single-ok");
      }
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  const { session } = h;
  const quotaCalls = () => h.execCalls.filter((c) => c.args[0] === "quota").length;

  await session.start();
  assert.equal(quotaCalls(), 1);
  assert.equal(session.getSnapshot().cards[0].quota.windows[0].usedPct, 5);

  // Trigger 429 on the only Account -> last valid window (5%) stays dimmed.
  phase = 2;
  h.advance(QUOTA_TTL_MS + 1_000);
  await session.tick();
  assert.equal(quotaCalls(), 2);
  const card429 = session.getSnapshot().cards[0];
  assert.equal(card429.quota.status, "rate_limited");
  assert.equal(card429.quota.dimmed, true);
  assert.equal(card429.quota.windows[0].usedPct, 5, "preserves last valid window across 429");

  // 4 minutes later (still inside 10m backoff): automatic tick skips quota probe completely!
  phase = 3;
  h.advance(QUOTA_TTL_MS + 1_000);
  await session.tick();
  assert.equal(quotaCalls(), 2, "all-backed-off Machine executes zero automatic quota probes");

  // After 10m backoff expires: next tick resumes probing and clears backoff!
  h.advance(RATE_LIMIT_BACKOFF_MS);
  await session.tick();
  assert.equal(quotaCalls(), 3);
  assert.equal(session.getSnapshot().cards[0].quota.status, "ok");
  assert.equal(session.getSnapshot().cards[0].quota.dimmed, false);

  session.close();
});

test("serialized status refresh dedupes non-fresh reads, queues fresh reads, and falls back when --refresh-identity is unsupported", async () => {
  let releaseFirstStatus = null;
  let statusCalls = 0;
  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") {
        statusCalls += 1;
        if (args.includes("--refresh-identity")) {
          return okJson(
            { schemaVersion: 1, error: { code: "invalid_argument", message: 'unknown flag "--refresh-identity"', exitCode: 2 } },
            2,
          );
        }
        if (statusCalls === 1) {
          await new Promise((resolve) => {
            releaseFirstStatus = resolve;
          });
        }
        return ran(statusCalls >= 2 ? "status-shim-healthy" : "status-multi-healthy");
      }
      if (args[0] === "quota") return ran("quota-healthy-critical");
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  const { session } = h;

  const first = session.refreshStatus();
  const deduped = session.refreshStatus(); // non-fresh -> dedupes immediately
  const fresh = session.refreshStatus({ fresh: true }); // waits for first, then re-reads
  await new Promise((r) => setImmediate(r));
  assert.equal(await deduped, null, "non-fresh concurrent status call dedupes");
  assert.equal(statusCalls, 1);

  releaseFirstStatus();
  await Promise.all([first, fresh]);
  assert.equal(statusCalls, 2, "fresh: true executes a second read after the in-flight one finishes");
  assert.equal(session.getSnapshot().routing.mode, "shim");

  // Older CLI rejecting `--refresh-identity` falls back cleanly to plain `status --json`.
  h.execCalls.length = 0;
  const fallback = await session.refreshStatus({ refreshIdentity: true });
  assert.equal(fallback.ok, true);
  assert.equal(
    h.execCalls.some((c) => c.args[0] === "status" && c.args.includes("--refresh-identity")),
    true,
  );
  assert.equal(
    h.execCalls.some((c) => c.args[0] === "status" && !c.args.includes("--refresh-identity")),
    true,
  );
  session.close();
});

test("remote CLI update passes local cached executable and invalidates only the remote Machine cache", async () => {
  let vpsUpdated = false;
  let passedLocalExec = null;
  const h = createPanelSessionHarness({
    spaces: [
      { id: "s1", name: "local", folder: "/Users/dev/app", machine: null, active: true },
      { id: "s2", name: "vps", folder: "/home/dev/api", machine: "vps", active: false },
    ],
    focused: { space: "s1", cwd: "/Users/dev/app" },
    machines: [
      { name: null, layout: "ready" },
      { name: "vps", layout: "ready" },
    ],
    exec: async (cmd, args, opts) => {
      if (opts?.on === "vps") {
        // After update, bare `herdr-accounts` is gone on vps; `~/.local/bin` succeeds.
        if (vpsUpdated && cmd === "herdr-accounts") throw new Error("cannot run program: ENOENT");
        const sub = cmd === "sh" ? args[3] : args[0];
        if (sub === "status") {
          const doc = fixtureJson("status-linux-remote");
          doc.cliVersion = vpsUpdated ? EXPECTED_CLI_VERSION : "0.0.9";
          return okJson(doc);
        }
        if (sub === "quota") return ran("quota-single-ok");
        if (sub === "use") return ran("use-default");
      }
      if (args[0] === "status") return ran("status-multi-healthy");
      if (args[0] === "quota") return ran("quota-healthy-critical");
      if (args[0] === "use") return ran("use-default");
      throw new Error(`unexpected: ${cmd} ${args.join(" ")}`);
    },
    installCli: async ({ machine, localExecutable }) => {
      passedLocalExec = { machine, localExecutable };
      vpsUpdated = true;
      return { ok: true, executable: "~/.local/bin/herdr-accounts", reported: EXPECTED_CLI_VERSION };
    },
  });
  const { session } = h;

  // Hydrate Local first so local resolvedExecutable is cached as `herdr-accounts`.
  await session.start();
  // Switch to remote "vps", observe outdated CLI, and update it.
  await session.selectMachine("vps");
  assert.equal(session.getSnapshot().install.kind, "outdated");

  assert.equal(await session.installCli(), true);
  assert.deepEqual(passedLocalExec, { machine: "vps", localExecutable: "herdr-accounts" });
  assert.equal(session.getSnapshot().install.kind, null);

  // Remote mutation uses the newly resolved `~/.local/bin` sh wrapper; Local still uses its cached `herdr-accounts`.
  h.execCalls.length = 0;
  await session.useAccount("default");
  assert.equal(h.execCalls[0].cmd, "sh", "vps uses newly resolved wrapper after invalidation");

  h.execCalls.length = 0;
  await session.selectMachine(null);
  await session.useAccount("default");
  assert.equal(h.execCalls[0].cmd, "herdr-accounts", "local executable cache remained intact");

  session.close();
});
