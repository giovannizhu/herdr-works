// Single-seam end-to-end Panel Session & state-machine tests fed with real
// recorded `herdr-accounts --json` fixtures through the shared test harness.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATUS_POLL_MS,
  QUOTA_TTL_MS,
  RATE_LIMIT_BACKOFF_MS,
  CONFIRM_REMOVE_MS,
  TERMINAL_POLL_MS,
  TERMINAL_TIMEOUT_MS,
} from "../mods/account-manager/core/panel-session.js";
import { settingsPath, parseSettings } from "../mods/account-manager/core/persistence.js";
import { projectCard } from "../mods/account-manager/core/cards.js";
import { SHARED_STATE_KEY } from "../mods/account-manager/core/shared-bridge.js";
import { localizeMessage } from "../mods/account-manager/core/i18n.js";
import {
  createPanelSessionHarness,
  fixtureJson,
  okJson,
  ran,
} from "./helpers/panel-session-harness.js";

const en = (value) => localizeMessage("en", value);

test("CLI missing vs 30s timeout surfaces distinct states and timeout never retries alternate paths", async () => {
  // 1. CLI missing
  const missing = createPanelSessionHarness({
    exec: async () => {
      throw new Error("cannot run program: ENOENT");
    },
  });
  await missing.session.start();
  const sMissing = missing.session.getSnapshot();
  assert.equal(sMissing.cliState, "missing");
  assert.deepEqual(sMissing.cards, []);
  assert.ok(sMissing.install.manualCommand.length > 0);
  assert.equal(missing.execCalls.length, 2, "tries PATH then ~/.local/bin");

  // 2. 30s timeout
  const timedOut = createPanelSessionHarness({
    exec: async () => {
      throw new Error("`herdr.exec`: herdr-accounts took longer than 30 s and was stopped");
    },
  });
  await timedOut.session.start();
  const sTimeout = timedOut.session.getSnapshot();
  assert.equal(sTimeout.cliState, "timed_out");
  assert.equal(timedOut.execCalls.length, 1, "timeout must never retry alternate path");
  assert.match(en(sTimeout.statusError.message), /timed out/i);
});

test("multi-Machine defaults to focused space until pinned, lists Local + remotes, and preserves cached cards offline", async () => {
  let vpsOnline = true;
  const h = createPanelSessionHarness({
    spaces: [
      { id: "s1", name: "local-app", folder: "/Users/dev/app", machine: null, active: false },
      { id: "vps/s2", name: "remote-api", folder: "/home/dev/api", machine: "vps", active: true },
    ],
    focused: { space: "vps/s2", cwd: "/home/dev/api" },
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

  await h.session.start();

  // Defaults to focused workspace's remote Machine ("vps").
  let snap = h.session.getSnapshot();
  assert.equal(snap.selectedMachine, "vps");
  assert.deepEqual(
    snap.machineOptions.map((m) => [m.label, m.machine, m.layout]),
    [
      ["Local", null, "ready"],
      ["vps", "vps", "ready"],
      ["buildbox", "buildbox", "loading"],
    ],
  );
  assert.equal(snap.cards.length, 1);
  assert.equal(snap.cards[0].email, "remote@example.com");

  // Unpinned: if focused space moves to Local, selectedMachine follows.
  h.host.setFocused({ space: "s1", cwd: "/Users/dev/app" });
  assert.equal(h.session.getSnapshot().selectedMachine, null);

  // Pinning explicitly to "vps" locks it even if focused space stays on Local.
  await h.session.selectMachine("vps");
  assert.equal(h.session.getSnapshot().selectedMachine, "vps");
  h.host.setFocused({ space: "s1", cwd: "/Users/dev/app" });
  assert.equal(h.session.getSnapshot().selectedMachine, "vps");

  // Remote Machine goes offline: cached cards stay preserved calmly!
  vpsOnline = false;
  h.host.setMachines([
    { name: null, layout: "ready" },
    { name: "vps", layout: "unavailable" },
    { name: "buildbox", layout: "loading" },
  ]);
  await h.session.refreshStatus();
  snap = h.session.getSnapshot();
  assert.equal(snap.machineLayout, "unavailable");
  assert.equal(snap.cliState, "unreachable");
  assert.equal(snap.cards.length, 1, "cached Accounts must survive temporary offline state");
  assert.equal(snap.cards[0].email, "remote@example.com");

  // Switching to loading Machine shows loading cleanly without calling exec.
  const callsBefore = h.execCalls.length;
  await h.session.selectMachine("buildbox");
  assert.equal(h.session.getSnapshot().machineLayout, "loading");
  assert.equal(h.execCalls.length, callsBefore, "must not exec while Machine layout is loading");
});

test("demand-gated Quota Snapshots enforce 4m visible-only TTL, hidden pause, 10m 429 backoff, and manual Refresh", async () => {
  let quotaPhase = 1;
  let h;
  h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-mixed-states");
      if (args[0] === "quota") {
        if (args.includes("--all")) {
          if (quotaPhase === 1) {
            // Initial probe: default and acc-429 both healthy so acc-429 has last-known bars.
            return okJson({
              schemaVersion: 1,
              fetchedAt: h.host.now(),
              harnesses: {
                claude: {
                  accounts: [
                    { id: "default", status: "ok", plan: "Max 20x", windows: [{ id: "5h", label: "5h", usedPct: 91, resetsAt: 1893474000000 }], retryAfterMs: null, errorCode: null },
                    { id: "acc-429", status: "ok", plan: "Pro", windows: [{ id: "5h", label: "5h", usedPct: 35, resetsAt: 1893474000000 }], retryAfterMs: null, errorCode: null },
                    { id: "acc-stale", status: "ok", plan: "Pro", windows: [{ id: "5h", label: "5h", usedPct: 62, resetsAt: 1893474000000 }], retryAfterMs: null, errorCode: null },
                    { id: "acc-low", status: "ok", plan: "Pro", windows: [{ id: "5h", label: "5h", usedPct: 24, resetsAt: 1893479400000 }], retryAfterMs: null, errorCode: null },
                  ],
                },
              },
            });
          }
          return ran("quota-mixed-states");
        }
        // Single-account probe (used when some accounts are in 429 backoff).
        const account = args[3];
        return okJson({
          schemaVersion: 1,
          fetchedAt: h.host.now(),
          harnesses: {
            claude: {
              accounts: [
                { id: account, status: "ok", plan: "Pro", windows: [{ id: "5h", label: "5h", usedPct: 20, resetsAt: 1893479400000 }], retryAfterMs: null, errorCode: null },
              ],
            },
          },
        });
      }
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });

  await h.session.start();
  const quotaCalls = () => h.execCalls.filter((c) => c.args[0] === "quota");
  assert.equal(quotaCalls().length, 1, "initial visible open runs one quota probe");

  // Before 4m TTL expires: tick does zero quota probes.
  h.advance(QUOTA_TTL_MS - 1_000);
  await h.session.tick();
  assert.equal(quotaCalls().length, 1);

  // Hidden window: even after 4m TTL, zero probes run!
  h.setWindow({ visible: false });
  h.advance(10_000);
  await h.session.tick();
  assert.equal(quotaCalls().length, 1, "hidden window pauses all quota probes");

  // Window visible again -> triggers phase 2 (quota-mixed-states with 429, stale, 401, unsupported).
  quotaPhase = 2;
  h.setWindow({ visible: true });
  await h.session.tick();
  assert.equal(quotaCalls().length, 2);

  // Verify acc-429 kept dimmed last-valid 35% bar with 10m backoff, and F4 acc-stale kept 62% bar with no Sign in!
  const snap = h.session.getSnapshot();
  const card429 = snap.cards.find((c) => c.id === "acc-429");
  assert.equal(card429.quota.status, "rate_limited");
  assert.equal(card429.quota.dimmed, true);
  assert.equal(card429.quota.windows[0].usedPct, 35, "429 preserves last valid bars dimmed");
  assert.match(card429.quota.subtitle, /Rate limited · retry in 10m/);

  const cardStale = snap.cards.find((c) => c.id === "acc-stale");
  assert.equal(cardStale.isSignedIn, true, "F4: stale account stays signed in");
  assert.equal(cardStale.surface, "raised");
  assert.equal(cardStale.quota.status, "stale");
  assert.equal(cardStale.quota.dimmed, true);
  assert.equal(cardStale.quota.subtitle, "Start a session to refresh");
  assert.equal(cardStale.quota.windows[0].usedPct, 62, "F4: stale preserves last-known bars dimmed");
  assert.equal(cardStale.actions.signIn.visible, false, "F4: stale must NOT show Sign in CTA");

  const card401 = snap.cards.find((c) => c.id === "acc-401");
  assert.equal(card401.quota.subtitle, "Session expired");
  assert.equal(card401.actions.signIn.visible, true, "auth_expired promotes Sign in CTA");
  assert.equal(card401.actions.signIn.primary, true);

  const cardUnsigned = snap.cards.find((c) => c.id === "acc-unsigned");
  assert.equal(cardUnsigned.isSignedIn, false);
  assert.equal(cardUnsigned.surface, "surface");
  assert.equal(cardUnsigned.showQuotaBars, false);
  assert.equal(cardUnsigned.actions.signIn.visible, true);

  // Advance 4m (still inside 10m 429 backoff): automatic tick MUST exclude acc-429!
  const beforeBackoffTick = quotaCalls().length;
  h.advance(QUOTA_TTL_MS + 1_000);
  await h.session.tick();
  const newQuotaCalls = quotaCalls().slice(beforeBackoffTick);
  assert.ok(newQuotaCalls.length > 0, "eligible non-backed-off accounts still refresh after 4m");
  assert.equal(
    newQuotaCalls.some((c) => c.args.includes("acc-429") || c.args.includes("--all")),
    false,
    "acc-429 must be excluded while inside 10m 429 backoff",
  );

  // Advance past 10m backoff: automatic tick resumes full --all probe.
  const beforeExpiryTick = quotaCalls().length;
  h.advance(RATE_LIMIT_BACKOFF_MS);
  await h.session.tick();
  assert.equal(quotaCalls().slice(beforeExpiryTick).some((c) => c.args.includes("--all")), true);

  // Turning autoQuota off pauses automatic quota refresh; manual refreshAll still forces a probe.
  await h.session.setAutoQuota(false);
  const beforeManualOnly = quotaCalls().length;
  h.advance(QUOTA_TTL_MS * 2);
  await h.session.tick();
  assert.equal(quotaCalls().length, beforeManualOnly, "autoQuota=false stops automatic probes");

  await h.session.refreshAll();
  assert.equal(quotaCalls().length, beforeManualOnly + 1, "manual refresh forces quota probe");
});

test("hydration-before-write CAS persistence protects disk settings and retries on CAS mismatch", async () => {
  const path = settingsPath("/Users/dev/.config/herdr-app");
  let resolveRead;
  let failOnce = true;

  const h = createPanelSessionHarness({
    files: { [path]: '{"version":1,"autoQuota":true}\n' },
    readTextFile: async (p, _opts, files) => {
      if (p === path && resolveRead === undefined) {
        return new Promise((res) => {
          resolveRead = () => res(files.get(p) ?? null);
        });
      }
      return files.get(p) ?? null;
    },
    writeTextFile: async (p, text, expected, files) => {
      if (failOnce) {
        failOnce = false;
        // Simulate external writer updating disk before our first CAS write.
        files.set(p, '{"version":1,"autoQuota":true,"extra":1}\n');
        throw new Error("CAS mismatch");
      }
      const cur = files.get(p) ?? null;
      if (cur !== expected) throw new Error("CAS mismatch");
      files.set(p, text);
      return null;
    },
    exec: async (_cmd, args) => (args[0] === "status" ? ran("status-single-default") : ran("quota-single-ok")),
  });

  const startPromise = h.session.start();

  // User toggles autoQuota BEFORE hydration resolves: must NOT write prematurely!
  const togglePromise = h.session.setAutoQuota(false);
  assert.equal(h.host.writeCalls.length, 0, "must never write settings before disk hydration finishes");

  // Complete hydration -> deferred write executes, hits simulated CAS conflict, re-reads, and succeeds on retry!
  resolveRead();
  await Promise.all([startPromise, togglePromise]);

  assert.equal(h.host.writeCalls.length, 2, "first CAS attempt + single retry after re-read");
  assert.equal(h.host.writeCalls[0].expected, '{"version":1,"autoQuota":true}\n');
  assert.equal(h.host.writeCalls[1].expected, '{"version":1,"autoQuota":true,"extra":1}\n');
  assert.deepEqual(parseSettings(h.host.files.get(path)), { version: 1, autoQuota: false });
  assert.equal(h.session.getSnapshot().settings.autoQuota, false);
});

test("F6 safe Remove disables while Live Sessions exist, arms inline Remove? with 3.5s auto-disarm, and never passes --force", async () => {
  const statusWithLiveAcc2 = fixtureJson("status-multi-healthy");
  statusWithLiveAcc2.harnesses.claude.accounts[1].liveSessions = [
    { pid: 41820, sessionId: "0195b8c0-0000-7000-8000-000000000002", cwd: "/Users/dev/work/app" },
  ];

  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return okJson(statusWithLiveAcc2);
      if (args[0] === "quota") return ran("quota-healthy-critical");
      if (args[0] === "remove") return ran("remove-ok");
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });

  await h.session.start();

  // acc2 has 1 live session -> Remove disabled with "1 live" hint, armRemove refused.
  let snap = h.session.getSnapshot();
  const acc2Card = snap.cards.find((c) => c.id === "acc2");
  assert.equal(acc2Card.actions.remove.visible, true);
  assert.equal(acc2Card.actions.remove.disabled, true);
  assert.equal(acc2Card.actions.remove.disabledHint, "1 live");
  assert.equal(h.session.armRemove("acc2"), false);

  // Default account cannot be removed.
  assert.equal(snap.cards.find((c) => c.id === "default").actions.remove.visible, false);

  // work has 0 live sessions -> armRemove arms inline Remove? and auto-disarms after 3.5s.
  assert.equal(h.session.armRemove("work"), true);
  snap = h.session.getSnapshot();
  const workCard = snap.cards.find((c) => c.id === "work");
  assert.equal(workCard.actions.remove.armed, true);
  assert.match(workCard.actions.remove.confirmCopy, /~\/\.claude/);
  assert.match(workCard.actions.remove.confirmCopy, /Keychain/i);

  h.advance(CONFIRM_REMOVE_MS - 1);
  await h.session.tick();
  assert.equal(h.session.getSnapshot().cards.find((c) => c.id === "work").actions.remove.armed, true);

  h.advance(2);
  await h.session.tick();
  assert.equal(h.session.getSnapshot().cards.find((c) => c.id === "work").actions.remove.armed, false, "auto-disarms after 3.5s");

  // Re-arm and confirm removal -> calls `remove --harness claude work --yes --json` (NO --force).
  assert.equal(h.session.armRemove("work"), true);
  const res = await h.session.confirmRemove("work");
  assert.equal(res.ok, true);
  const rmCall = h.execCalls.find((c) => c.args[0] === "remove");
  assert.deepEqual(rmCall.args, ["remove", "--harness", "claude", "work", "--yes", "--json"]);
  assert.equal(rmCall.args.includes("--force"), false);
});

test("simulated Sign-in Terminal flow launches auth login, polls every 3s while visible, auto-completes + probes quota, and handles 5m timeout", async () => {
  let signedIn = false;
  const h = createPanelSessionHarness({
    spaces: [{ id: "s1", name: "app", folder: "/Users/dev/work/app", machine: null, active: true }],
    focused: { space: "s1", cwd: "/Users/dev/work/app" },
    exec: async (_cmd, args) => {
      if (args[0] === "status") {
        return signedIn ? ran("status-after-signin") : ran("status-multi-healthy");
      }
      if (args[0] === "quota") {
        return args.includes("work") ? ran("quota-single-ok") : ran("quota-healthy-critical");
      }
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });

  await h.session.start();

  // Launch Sign in… on unsigned `work`.
  const launched = h.session.startSignIn("work");
  assert.equal(launched.ok, true);
  assert.equal(h.runCalls.length, 1);
  assert.equal(h.runCalls[0].name, "tab.new");
  assert.equal(h.runCalls[0].args.folder, "/Users/dev/work/app");
  assert.equal("cwd" in h.runCalls[0].args, false);
  assert.equal(h.runCalls[0].args.name, "Sign in · work");
  assert.deepEqual(h.runCalls[0].args.argv, ["herdr-accounts", "run", "--harness", "claude", "work", "--", "auth", "login"]);
  assert.equal(h.session.getSnapshot().cards.find((c) => c.id === "work").actions.signIn.pending, true);

  // Polling pauses when window is hidden.
  const statusCountBeforeHidden = h.execCalls.filter((c) => c.args[0] === "status").length;
  h.setWindow({ visible: false });
  h.advance(TERMINAL_POLL_MS * 2);
  await h.session.tick();
  assert.equal(h.execCalls.filter((c) => c.args[0] === "status").length, statusCountBeforeHidden);

  // Visible: polls every 3s; while still loggedIn=false keeps pending.
  h.setWindow({ visible: true });
  await h.session.tick();
  assert.equal(h.execCalls.filter((c) => c.args[0] === "status").length, statusCountBeforeHidden + 1);
  assert.equal(h.session.getSnapshot().signingIn.accountId, "work");

  // User finishes OAuth login in Sign-in Terminal -> next 3s tick detects loggedIn=true & probes work quota!
  signedIn = true;
  h.advance(TERMINAL_POLL_MS);
  await h.session.tick();

  assert.equal(h.session.getSnapshot().signingIn, null, "pending sign-in clears automatically");
  const workQuotaCall = h.execCalls.find((c) => c.args[0] === "quota" && c.args.includes("work"));
  assert.ok(workQuotaCall, "triggers immediate quota probe for newly signed-in Account");
  const workCard = h.session.getSnapshot().cards.find((c) => c.id === "work");
  assert.equal(workCard.isSignedIn, true);
  assert.equal(workCard.quota.status, "ok");
  assert.equal(workCard.quota.windows[0].usedPct, 5);

  // 5-minute timeout path: starting sign-in and never logging in stops cleanly after TERMINAL_TIMEOUT_MS.
  signedIn = false;
  await h.session.refreshStatus();
  h.session.startSignIn("work");
  assert.equal(h.session.getSnapshot().signingIn.accountId, "work");
  h.advance(TERMINAL_TIMEOUT_MS);
  await h.session.tick();
  assert.equal(h.session.getSnapshot().signingIn, null, "sign-in polling stops cleanly at 5m timeout");
});

test("create/sync/use/New Tab/routing actions and diff-only sanitized shared() bridge work end-to-end", async () => {
  let syncMode = "conflict";
  let statusFixture = "status-multi-healthy";
  const h = createPanelSessionHarness({
    spaces: [],
    focused: null,
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran(statusFixture);
      if (args[0] === "quota") return ran("quota-healthy-critical");
      if (args[0] === "create") return ran("create-work");
      if (args[0] === "sync") {
        if (args.includes("--all")) return ran("sync-all");
        return syncMode === "conflict" ? ran("sync-unshared-overwritten") : ran("sync-deferred-live");
      }
      if (args[0] === "use") return ran("use-acc2");
      if (args[0] === "routing" && args[1] === "shim" && args[2] === "install") return ran("routing-shim-install");
      if (args[0] === "routing" && args[1] === "shim" && args[2] === "uninstall") return ran("routing-shim-uninstall");
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });

  await h.session.start();

  // Shared bridge emitted sanitized snapshot once; repeated no-op tick emits nothing extra.
  const sharedAfterStart = h.sharedWrites.length;
  assert.ok(sharedAfterStart >= 1);
  assert.equal(h.sharedWrites[sharedAfterStart - 1][0], SHARED_STATE_KEY);
  const sharedJson = JSON.stringify(h.sharedWrites[sharedAfterStart - 1][1]);
  assert.equal(sharedJson.includes("credentialSource"), false);
  assert.equal(sharedJson.includes("configDir"), false);

  await h.session.tick();
  assert.equal(h.sharedWrites.length, sharedAfterStart, "diff-only bridge does not re-emit identical state");

  // New Tab when no open space exists uses space.new with explicit machine: "".
  const tabRes = h.session.launchNewTab("acc2");
  assert.equal(tabRes.ok, true);
  assert.equal(h.runCalls[0].name, "space.new");
  assert.equal(h.runCalls[0].args.machine, "");

  // Invalid profile name rejected locally without exec.
  const callsBeforeBadCreate = h.execCalls.length;
  const badCreate = await h.session.createProfile("default");
  assert.equal(badCreate.ok, false);
  assert.equal(h.execCalls.length, callsBeforeBadCreate);

  // Valid create + sync unshared/overwritten + sync deferred live_session + use + shim install.
  const okCreate = await h.session.createProfile("work");
  assert.equal(okCreate.ok, true);

  const sync1 = await h.session.syncProfile("acc2");
  assert.equal(sync1.ok, true);
  assert.match(en(h.session.getSnapshot().notice.text), /overwritten/i);
  assert.match(en(h.session.getSnapshot().notice.text), /unshared/i);

  syncMode = "deferred";
  const sync2 = await h.session.syncProfile("acc2");
  assert.equal(sync2.ok, true);
  assert.match(en(h.session.getSnapshot().notice.text), /live session/i);

  const useRes = await h.session.useAccount("acc2");
  assert.equal(useRes.ok, true);

  // Shadowed routing health projection.
  statusFixture = "status-shim-shadowed";
  await h.session.installShim();
  const routing = h.session.getSnapshot().routing;
  assert.equal(routing.mode, "shim");
  assert.equal(routing.healthy, false);
  assert.equal(routing.warningCode, "shim_shadowed");
  assert.ok(routing.fixCommand.includes("export PATH="));
  assert.ok(routing.shellInitCommand.includes("herdr-accounts routing shell-init"));

  // Non-OAuth Account capability projection (v2 external/api-endpoint readiness).
  const snap = h.session.getSnapshot();
  assert.equal(snap.showHarnessFilter, false, "single Harness hides filter strip in v1");

  // close() clears timers/watchers cleanly.
  h.session.close();
  const callsAfterClose = h.execCalls.length;
  h.advance(STATUS_POLL_MS * 2);
  await h.session.tick();
  assert.equal(h.execCalls.length, callsAfterClose, "closed session performs zero work");
});

test("in-flight dedupe prevents stacked concurrent status and quota probes", async () => {
  let resolveQuota;
  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-single-default");
      if (args[0] === "quota") {
        return new Promise((res) => {
          resolveQuota = () => res(ran("quota-single-ok"));
        });
      }
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });

  await h.session.refreshStatus();

  const p1 = h.session.refreshQuota({ force: true });
  const p2 = h.session.refreshQuota({ force: true });
  assert.equal(h.session.getSnapshot().busy, "quota");
  assert.equal(h.execCalls.filter((c) => c.args[0] === "quota").length, 1, "second concurrent probe must dedupe");

  resolveQuota();
  await Promise.all([p1, p2]);
  assert.equal(h.session.getSnapshot().busy, null);
});

test("non-OAuth Account capabilities, unsupported quota, pointer_unresolved warning, and multi-Harness filter readiness", async () => {
  const statusPtr = fixtureJson("status-pointer-unresolved");
  // Inject a v2-shaped external/api-endpoint account and a second harness to verify extensibility contracts.
  statusPtr.harnesses.claude.accounts.push({
    id: "proxy-api",
    kind: "api-endpoint",
    isDefault: false,
    status: "ready",
    configDir: "/Users/dev/.claude-profiles/proxy-api/home",
    loggedIn: true,
    credentialSource: "env",
    email: "",
    org: "Custom Gateway",
    plan: "",
    identitySubtitle: "Custom Gateway",
    syncState: "synced",
    capabilities: {
      canSetDefault: true,
      canLaunchTab: true,
      canSignIn: false,
      canSync: false,
      canRemove: false,
      canProbeQuota: false,
    },
    liveSessions: [],
  });
  statusPtr.harnesses.codex = {
    ...structuredClone(statusPtr.harnesses.claude),
    id: "codex",
    displayName: "Codex",
    accounts: [statusPtr.harnesses.claude.accounts[0]],
  };

  const quotaMixed = fixtureJson("quota-mixed-states");
  quotaMixed.harnesses.claude.accounts.push({
    id: "proxy-api",
    status: "unsupported",
    plan: "",
    windows: [],
    retryAfterMs: null,
    errorCode: null,
  });

  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return okJson(statusPtr);
      if (args[0] === "quota") return okJson(quotaMixed);
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });

  await h.session.start();
  const snap = h.session.getSnapshot();

  // Status and quota --all omit --harness so multiple registered Harnesses are auto-discovered.
  const statusCall = h.execCalls.find((c) => c.args[0] === "status");
  const quotaAllCall = h.execCalls.find((c) => c.args[0] === "quota" && c.args.includes("--all"));
  assert.deepEqual(statusCall.args, ["status", "--json"]);
  assert.deepEqual(quotaAllCall.args, ["quota", "--all", "--json"]);

  assert.equal(snap.showHarnessFilter, true, "2+ Harnesses reveals Harness filter strip");
  assert.equal(snap.routing.warningCode, "pointer_unresolved");
  assert.equal(snap.routing.healthKind, "warning");

  const apiCard = snap.cards.find((c) => c.id === "proxy-api");
  assert.equal(apiCard.kind, "api-endpoint");
  assert.equal(apiCard.showQuotaBars, false, "unsupported omits subscription bars without error");
  assert.equal(apiCard.quota.omitBars, true);
  assert.equal(apiCard.quota.isError, false);
  assert.equal(apiCard.actions.setDefault.visible, true);
  assert.equal(apiCard.actions.newTab.visible, true);
  assert.equal(apiCard.actions.signIn.visible, false);
  assert.equal(apiCard.actions.sync.visible, false);
  assert.equal(apiCard.actions.remove.visible, false);

  h.session.selectHarness("codex");
  assert.equal(h.session.getSnapshot().activeHarness.id, "codex");
});

test("Default Account shows Sign in… when unsigned or auth_expired, and hides it when signed-in healthy or stale", () => {
  const defaultCaps = {
    canSetDefault: true,
    canLaunchTab: true,
    canSignIn: true,
    canSync: false,
    canRemove: false,
    canProbeQuota: true,
  };
  const unsignedDefault = projectCard({
    id: "default",
    isDefault: true,
    loggedIn: false,
    status: "needs_auth",
    identitySubtitle: "",
    capabilities: defaultCaps,
  });
  const expiredDefault = projectCard(
    {
      id: "default",
      isDefault: true,
      loggedIn: true,
      status: "ready",
      identitySubtitle: "primary@example.com",
      capabilities: defaultCaps,
    },
    {
      activeAccount: "default",
      quotaEntry: { status: "unavailable", errorCode: "auth_expired", windows: [], lastValidWindows: [] },
    },
  );
  const healthyDefault = projectCard(
    {
      id: "default",
      isDefault: true,
      loggedIn: true,
      status: "ready",
      identitySubtitle: "primary@example.com",
      capabilities: defaultCaps,
    },
    {
      activeAccount: "default",
      quotaEntry: { status: "ok", windows: [{ id: "5h", label: "5h", usedPct: 20, resetsAt: null }], lastValidWindows: [] },
    },
  );
  const staleDefault = projectCard(
    {
      id: "default",
      isDefault: true,
      loggedIn: true,
      status: "ready",
      identitySubtitle: "primary@example.com",
      capabilities: defaultCaps,
    },
    {
      activeAccount: "default",
      quotaEntry: { status: "stale", windows: [], lastValidWindows: [{ id: "5h", label: "5h", usedPct: 20, resetsAt: null }] },
    },
  );
  const managedCard = projectCard({
    id: "work",
    isDefault: false,
    loggedIn: false,
    status: "needs_auth",
    identitySubtitle: "",
    capabilities: { canSetDefault: true, canLaunchTab: true, canSignIn: true, canSync: true, canRemove: true, canProbeQuota: true },
  });

  assert.equal(unsignedDefault.identitySubtitle, "Default (~/.claude)");
  assert.equal(unsignedDefault.metaText, "Not signed in");
  assert.equal(unsignedDefault.actions.signIn.visible, true);
  assert.equal(unsignedDefault.actions.signIn.primary, true);
  assert.equal(expiredDefault.actions.signIn.visible, true);
  assert.equal(expiredDefault.actions.signIn.primary, true);
  assert.equal(healthyDefault.metaText, "0 live");
  assert.equal(healthyDefault.actions.signIn.visible, false);
  assert.equal(staleDefault.actions.signIn.visible, false);
  assert.equal(managedCard.identitySubtitle, "Isolated profile ready");
  assert.equal(managedCard.metaText, "Not signed in");
});

test("re-signing into an auth_expired Account stays pending until quota recovers instead of clearing on tick 1", async () => {
  let recovered = false;
  let h;
  h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-mixed-states");
      if (args[0] === "quota") {
        if (args.includes("acc-401")) {
          if (!recovered) {
            return okJson({
              schemaVersion: 1,
              fetchedAt: h.host.now(),
              harnesses: {
                claude: {
                  accounts: [
                    { id: "acc-401", status: "unavailable", plan: "Pro", windows: [], retryAfterMs: null, errorCode: "auth_expired" },
                  ],
                },
              },
            });
          }
          return okJson({
            schemaVersion: 1,
            fetchedAt: h.host.now(),
            harnesses: {
              claude: {
                accounts: [
                  {
                    id: "acc-401",
                    status: "ok",
                    plan: "Pro",
                    windows: [{ id: "5h", label: "5h", usedPct: 14, resetsAt: 1893474000000 }],
                    retryAfterMs: null,
                    errorCode: null,
                  },
                ],
              },
            },
          });
        }
        return ran("quota-mixed-states");
      }
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });

  await h.session.start();

  // acc-401 is already loggedIn=true in status, with auth_expired quota -> shows Sign in….
  let card = h.session.getSnapshot().cards.find((c) => c.id === "acc-401");
  assert.equal(card.isSignedIn, true);
  assert.equal(card.quota.subtitle, "Session expired");
  assert.equal(card.actions.signIn.visible, true);

  h.session.startSignIn("acc-401");
  assert.equal(h.session.getSnapshot().signingIn?.accountId, "acc-401");

  // Tick 1: status still reports loggedIn=true and quota is still auth_expired -> MUST NOT clear signingIn!
  h.advance(TERMINAL_POLL_MS);
  await h.session.tick();
  assert.equal(h.session.getSnapshot().signingIn?.accountId, "acc-401", "tick 1 must keep signingIn pending until quota recovers");
  assert.equal(h.session.getSnapshot().cards.find((c) => c.id === "acc-401").actions.signIn.pending, true);

  // Tick 2: user finishes re-sign-in and quota recovers -> signingIn clears and card shows healthy quota!
  recovered = true;
  h.advance(TERMINAL_POLL_MS);
  await h.session.tick();
  assert.equal(h.session.getSnapshot().signingIn, null, "signingIn clears once quota recovers");
  assert.match(en(h.session.getSnapshot().notice?.text), /Signed in to acc-401/);
  card = h.session.getSnapshot().cards.find((c) => c.id === "acc-401");
  assert.equal(card.quota.status, "ok");
  assert.equal(card.quota.windows[0].usedPct, 14);
  assert.equal(card.actions.signIn.visible, false);
});

test("a broken Active Pointer is flagged before any launch with a one-step Use Default recovery", async () => {
  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-pointer-unresolved");
      if (args[0] === "quota") return ran("quota-healthy-critical");
      if (args[0] === "use") return ran("use-default");
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  await h.session.start();
  const snap = h.session.getSnapshot();

  assert.ok(snap.brokenPointer, "snapshot flags the broken pointer");
  assert.equal(snap.brokenPointer.value, "/Users/dev/.claude-profiles/ghost/home");
  assert.match(snap.brokenPointer.detail, /does not map to any Account/);
  assert.deepEqual(snap.brokenPointer.recovery, { accountId: "default", label: "Use Default" });
  assert.equal(snap.cards.some((c) => c.isActive), false, "no card claims to be active");
  assert.equal(snap.suggestion, null);
  assert.equal(snap.routing.healthKind, "warning");
  assert.doesNotMatch(snap.routing.subtitle, /Falling back/i);

  await h.session.useAccount(snap.brokenPointer.recovery.accountId);
  const useCall = h.execCalls.find((c) => c.args[0] === "use");
  assert.ok(useCall.args.includes("default"));
});

test("a resolved Active Pointer raises no broken-pointer flag", async () => {
  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-multi-healthy");
      if (args[0] === "quota") return ran("quota-healthy-critical");
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  await h.session.start();
  assert.equal(h.session.getSnapshot().brokenPointer, null);
});

test("every card kind shows when its Account last launched, and nothing when it never has", async () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const withLaunches = (name, launches) => {
    const env = fixtureJson(name);
    for (const a of env.harnesses.claude.accounts) {
      if (launches[a.id]) a.lastLaunchedAt = launches[a.id];
    }
    return okJson(env);
  };
  const cardsFor = async (status) => {
    const h = createPanelSessionHarness({
      now,
      exec: async (_cmd, args) => (args[0] === "status" ? status : ran("quota-magpie-links")),
    });
    await h.session.start();
    return Object.fromEntries(h.session.getSnapshot().cards.map((c) => [c.id, c]));
  };

  const links = await cardsFor(
    withLaunches("status-magpie-links", {
      default: "2026-12-16T11:55:00Z",
      work: "2026-12-14T12:00:00Z",
      "magpie-alpha": "2026-12-16T11:59:40Z",
    }),
  );
  assert.equal(links.default.lastLaunchedText, "Last launched 5m ago");
  assert.equal(links.work.lastLaunchedText, "Last launched 2d ago");
  assert.equal(links["magpie-alpha"].lastLaunchedText, "Last launched just now");
  assert.equal(links["magpie-beta"].lastLaunchedText, "");

  const endpoints = await cardsFor(withLaunches("status-endpoints", { relay: "2026-12-16T09:00:00Z" }));
  assert.equal(endpoints.relay.lastLaunchedText, "Last launched 3h ago");
  assert.equal(endpoints.stored.lastLaunchedText, "");

  // A malformed time from the engine reads as never launched.
  const bad = await cardsFor(withLaunches("status-endpoints", { relay: "yesterday" }));
  assert.equal(bad.relay.lastLaunchedText, "");
});

// Sync settles in two exec round-trips once the executable is known.
test("Sync on a remote Machine reuses the resolved executable for its status refresh", async () => {
  const h = createPanelSessionHarness({
    spaces: [{ id: "s1", name: "app", folder: "/w", machine: "box", active: true }],
    machines: [{ name: null, layout: "ready" }, { name: "box", layout: "ready" }],
    focused: { space: "s1" },
    exec: async (cmd, args) => {
      // The bare name is not on Herdr's PATH: only the ~/.local/bin wrapper starts.
      if (cmd === "herdr-accounts") throw new Error("cannot run herdr-accounts: No such file or directory");
      const sub = cmd === "sh" ? args[3] : args[0];
      if (sub === "status") return ran("status-multi-healthy");
      if (sub === "sync") return ran("sync-all");
      if (sub === "quota") return ran("quota-healthy-critical");
      throw new Error(`unexpected: ${sub}`);
    },
  });
  await h.session.start();
  h.execCalls.length = 0;

  const res = await h.session.syncAll();

  assert.equal(res.ok, true);
  assert.deepEqual(
    h.execCalls.map((c) => [c.cmd, c.cmd === "sh" ? c.args[3] : c.args[0]]),
    [
      ["sh", "sync"],
      ["sh", "status"],
    ],
  );
});

test("Sync that finishes while a poll's status is in flight still settles on post-sync status", async () => {
  let synced = false;
  let release = null;
  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") {
        const fixtureName = synced ? "status-shim-shadowed" : "status-multi-healthy";
        if (release === "hold") await new Promise((r) => (release = r));
        return ran(fixtureName);
      }
      if (args[0] === "sync") {
        synced = true;
        return ran("sync-all");
      }
      if (args[0] === "quota") return ran("quota-healthy-critical");
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  await h.session.start();
  assert.notEqual(h.session.getSnapshot().routing.mode, "shim");

  // A poll's status read starts before Sync and answers with pre-sync state.
  release = "hold";
  h.advance(STATUS_POLL_MS);
  const polling = h.session.refreshStatus();
  await new Promise((r) => setImmediate(r));
  const syncing = h.session.syncAll();
  await new Promise((r) => setImmediate(r));
  const held = release;
  release = null;
  held();
  await Promise.all([polling, syncing]);

  assert.equal(h.session.getSnapshot().routing.mode, "shim");
});
