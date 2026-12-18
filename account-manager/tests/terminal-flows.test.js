// Terminal Flows tests: deterministic launch planning (`tab.new` / `space.new`,
// Sign-in Terminal, Magpie terminal interface, echo-off Set-key Terminal) and
// the shared 3-second / 5-minute watcher lifecycle exercised through the shared
// Panel Session seam with recorded `herdr-accounts --json` fixtures.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TERMINAL_POLL_MS,
  TERMINAL_TIMEOUT_MS,
  findSpaceForMachine,
  planAccountTabLaunch,
  planSignInLaunch,
  planMagpieInterfaceLaunch,
  planEndpointKeyLaunch,
} from "../mods/account-manager/core/terminal-flows.js";
import { createTranslator, localizeMessage } from "../mods/account-manager/core/i18n.js";
import { emptyEndpointDraft, draftFromAccount } from "../mods/account-manager/core/endpoint.js";
import {
  createPanelSessionHarness,
  fixtureJson,
  okJson,
  ran,
} from "./helpers/panel-session-harness.js";

const en = (value) => localizeMessage("en", value);

const LOCAL_SPACE = { id: "s1", name: "app", folder: "/Users/dev/work/app", machine: null, active: true };
const LOCAL_SPACE_2 = { id: "s2", name: "docs", folder: "/Users/dev/work/docs", machine: null, active: false };
const REMOTE_SPACE = { id: "vps/s9", name: "api", folder: "/home/dev/api", machine: "vps", active: false };

test("findSpaceForMachine prefers focused space on the selected Machine, else active, else first", () => {
  const spaces = [LOCAL_SPACE, LOCAL_SPACE_2, REMOTE_SPACE];
  assert.equal(findSpaceForMachine(spaces, { space: "s2", cwd: "/Users/dev/work/docs/sub" }, null)?.id, "s2");
  assert.equal(findSpaceForMachine(spaces, { space: "vps/s9" }, null)?.id, "s1");
  assert.equal(findSpaceForMachine(spaces, { space: "s1" }, "vps")?.id, "vps/s9");
  assert.equal(findSpaceForMachine(spaces, { space: "s1" }, "buildbox"), null);
});

test("launch planners emit tab.new with folder (never cwd) or space.new with explicit machine across all 4 terminal flows", () => {
  // 1. Account tab on open local space
  const tabPlan = planAccountTabLaunch({
    executable: "/Users/dev/.local/bin/herdr-accounts",
    harness: "claude",
    accountId: "acc2",
    machine: null,
    spaces: [LOCAL_SPACE, REMOTE_SPACE],
    focused: { space: "s1", cwd: "/Users/dev/work/app/pkg" },
  });
  assert.equal(tabPlan.command, "tab.new");
  assert.equal(tabPlan.args.space, "s1");
  assert.equal(tabPlan.args.folder, "/Users/dev/work/app/pkg");
  assert.equal("cwd" in tabPlan.args, false, "tab.new must never pass cwd");
  assert.deepEqual(tabPlan.args.argv, ["/Users/dev/.local/bin/herdr-accounts", "run", "--harness", "claude", "acc2"]);
  assert.equal(tabPlan.args.focus, true);

  // 2. Local space.new passes explicit empty string machine: ""
  const localSpacePlan = planAccountTabLaunch({
    executable: "herdr-accounts",
    accountId: "default",
    machine: null,
    spaces: [REMOTE_SPACE],
    focused: { space: "vps/s9", cwd: "/home/dev/api" },
  });
  assert.equal(localSpacePlan.command, "space.new");
  assert.equal(localSpacePlan.args.machine, "", "Local space.new must pass explicit empty string");
  assert.equal(localSpacePlan.args.folder, "");
  assert.deepEqual(localSpacePlan.args.argv, ["herdr-accounts", "run", "--harness", "claude", "default"]);

  // 3. Remote space.new passes machine name
  const remoteSpacePlan = planAccountTabLaunch({
    executable: "herdr-accounts",
    accountId: "acc2",
    machine: "buildbox",
    spaces: [LOCAL_SPACE],
    focused: { space: "s1", cwd: "/Users/dev/work/app" },
  });
  assert.equal(remoteSpacePlan.command, "space.new");
  assert.equal(remoteSpacePlan.args.machine, "buildbox");

  // 4. Sign-in Terminal (Claude Code)
  const signInTab = planSignInLaunch({
    executable: "herdr-accounts",
    harness: "claude",
    accountId: "work",
    machine: "vps",
    spaces: [LOCAL_SPACE, REMOTE_SPACE],
    focused: { space: "s1", cwd: "/Users/dev/work/app" },
  });
  assert.equal(signInTab.command, "tab.new");
  assert.equal(signInTab.args.space, "vps/s9");
  assert.equal(signInTab.args.folder, "/home/dev/api");
  assert.equal(signInTab.args.name, "Sign in · work");
  assert.deepEqual(signInTab.args.argv, ["herdr-accounts", "run", "--harness", "claude", "work", "--", "auth", "login"]);

  // 5. Magpie terminal interface
  const magpieTab = planMagpieInterfaceLaunch({
    machine: "vps",
    spaces: [LOCAL_SPACE, REMOTE_SPACE],
    focused: { space: "s1" },
  });
  assert.equal(magpieTab.command, "tab.new");
  assert.equal(magpieTab.args.space, "vps/s9");
  assert.equal(magpieTab.args.name, "Magpie");
  assert.deepEqual(magpieTab.args.argv, ["magpie", "tui"]);

  // 6. Echo-off Set-key Terminal (ADR 0004 amendment + ADR 0006 localized title)
  const fr = createTranslator("fr");
  const setKeyTab = planEndpointKeyLaunch({
    executable: "herdr-accounts",
    harness: "claude",
    accountId: "relay",
    machine: null,
    spaces: [LOCAL_SPACE],
    focused: { space: "s1" },
    tr: fr,
  });
  assert.equal(setKeyTab.command, "tab.new");
  assert.equal(setKeyTab.args.name, fr("launch.setKeyTab", { id: "relay" }));
  assert.deepEqual(setKeyTab.args.argv, ["herdr-accounts", "endpoint", "set-key", "--harness", "claude", "relay"]);
});

test("planSignInLaunch drives --no-browser solely from remote Machine status and CLI headless flag (no platform param)", () => {
  const localDesktop = planSignInLaunch({
    executable: "herdr-accounts",
    harness: "antigravity",
    accountId: "acc2",
    machine: null,
    headless: false,
    spaces: [LOCAL_SPACE],
    focused: { space: "s1" },
  });
  assert.deepEqual(localDesktop.args.argv, ["herdr-accounts", "run", "--harness", "antigravity", "acc2", "--", "login"]);

  const localHeadless = planSignInLaunch({
    executable: "herdr-accounts",
    harness: "antigravity",
    accountId: "acc2",
    machine: null,
    headless: true,
    spaces: [LOCAL_SPACE],
  });
  assert.deepEqual(localHeadless.args.argv, [
    "herdr-accounts",
    "run",
    "--harness",
    "antigravity",
    "acc2",
    "--",
    "login",
    "--no-browser",
  ]);

  const remoteHost = planSignInLaunch({
    executable: "herdr-accounts",
    harness: "antigravity",
    accountId: "acc2",
    machine: "vps",
    headless: false,
    spaces: [LOCAL_SPACE, REMOTE_SPACE],
  });
  assert.equal(remoteHost.args.space, "vps/s9");
  assert.deepEqual(remoteHost.args.argv, [
    "herdr-accounts",
    "run",
    "--harness",
    "antigravity",
    "acc2",
    "--",
    "login",
    "--no-browser",
  ]);
});

import {
  TERMINAL_POLL_MS as SESSION_POLL_MS,
  TERMINAL_TIMEOUT_MS as SESSION_TIMEOUT_MS,
  FAST_POLL_MS,
} from "../mods/account-manager/core/panel-session.js";
import { saveEndpoint } from "../mods/account-manager/core/endpoint.js";
import { createMachineStore } from "../mods/account-manager/core/machine-store.js";

test("Panel Session re-exports unified TERMINAL_POLL_MS / TERMINAL_TIMEOUT_MS and Machine Store has no dead platform method", () => {
  assert.equal(SESSION_POLL_MS, TERMINAL_POLL_MS);
  assert.equal(SESSION_TIMEOUT_MS, TERMINAL_TIMEOUT_MS);
  assert.equal(FAST_POLL_MS, TERMINAL_POLL_MS);
  assert.equal(typeof saveEndpoint, "function");

  const store = createMachineStore({ host: { exec: async () => ({ code: 0, stdout: "{}", stderr: "" }) } });
  assert.equal("platform" in store, false, "dead machineStore.platform helper must be removed");
});

test("Sign-in Terminal through Panel Session: launch, localized title, hidden pause, completion quota probe, and 5m timeout", async () => {
  let signedIn = false;
  const h = createPanelSessionHarness({
    locale: "fr",
    exec: (_cmd, args) => {
      if (args[0] === "status") return signedIn ? ran("status-after-signin") : ran("status-multi-healthy");
      if (args[0] === "quota") return args.includes("work") ? ran("quota-single-ok") : ran("quota-healthy-critical");
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session, cx } = h;
  await session.start();

  const fr = createTranslator("fr");
  const res = session.startSignIn("work", cx);
  assert.equal(res.ok, true);
  assert.equal(h.runCalls.length, 1);
  assert.equal(h.runCalls[0].name, "tab.new");
  assert.equal(h.runCalls[0].args.name, fr("launch.signInTab", { id: "work" }));
  assert.deepEqual(h.runCalls[0].args.argv, ["herdr-accounts", "run", "--harness", "claude", "work", "--", "auth", "login"]);
  assert.equal(session.getSnapshot().cards.find((c) => c.id === "work").actions.signIn.pending, true);

  const fastTimer = cx.everyTimers.find((t) => t.ms === TERMINAL_POLL_MS);
  assert.ok(fastTimer, "schedules 3s fast-poll timer");
  assert.equal(fastTimer.cancelled, false);

  // Hidden window skips status exec.
  const execsBeforeHidden = h.execCalls.filter((c) => c.args[0] === "status").length;
  h.setWindow({ visible: false });
  h.advance(TERMINAL_POLL_MS * 2);
  fastTimer.fire();
  await h.drain();
  assert.equal(h.execCalls.filter((c) => c.args[0] === "status").length, execsBeforeHidden);

  // Visible window polls and completes once loggedIn=true, probing quota and stopping fast-poll.
  h.setWindow({ visible: true });
  signedIn = true;
  fastTimer.fire();
  await h.drain();
  assert.equal(session.getSnapshot().signingIn, null);
  assert.equal(fastTimer.cancelled, true, "fast-poll cancels once sign-in completes");
  assert.equal(en(session.getSnapshot().notice.text), "Signed in to work.");
  assert.ok(h.execCalls.some((c) => c.args[0] === "quota" && c.args.includes("work")));

  // Timeout fires even while window is hidden.
  signedIn = false;
  await session.refreshStatus();
  session.startSignIn("work", cx);
  const timeoutTimer = cx.everyTimers.at(-1);
  h.setWindow({ visible: false });
  h.advance(TERMINAL_TIMEOUT_MS);
  timeoutTimer.fire();
  await h.drain();
  assert.equal(session.getSnapshot().signingIn, null);
  assert.equal(timeoutTimer.cancelled, true);
  assert.equal(en(session.getSnapshot().notice.text), "Sign-in watcher for work timed out. Refresh after completing sign-in.");
  session.close();
});

test("Sign-in Terminal re-sign-in handles mid-flow credential clear (loggedIn true -> false -> true)", async () => {
  let phase = "expired"; // expired -> cleared -> signed_in
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-mixed-states");
        const acc = doc.harnesses.claude.accounts.find((a) => a.id === "acc-401");
        if (phase === "cleared") {
          acc.loggedIn = false;
          acc.status = "needs_auth";
        } else {
          acc.loggedIn = true;
          acc.status = "ready";
        }
        return okJson(doc);
      }
      if (args[0] === "quota") {
        if (phase === "signed_in" && args.includes("acc-401")) {
          return okJson({
            schemaVersion: 1,
            fetchedAt: "2026-04-12T12:05:00Z",
            harnesses: { claude: { accounts: [{ id: "acc-401", status: "ok", plan: "Pro", windows: [{ id: "5h", usedPct: 8 }] }] } },
          });
        }
        return ran("quota-mixed-states");
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session } = h;
  await session.start();

  session.startSignIn("acc-401");
  assert.equal(session.getSnapshot().signingIn?.startedLoggedIn, true);

  // Credentials cleared mid-flow -> transitions watcher to await false -> true.
  phase = "cleared";
  h.advance(TERMINAL_POLL_MS);
  await session.tick();
  assert.equal(session.getSnapshot().signingIn?.accountId, "acc-401");
  assert.equal(session.getSnapshot().signingIn?.startedLoggedIn, false);

  // User completes fresh login -> loggedIn flips true, clears watcher, probes quota.
  phase = "signed_in";
  h.advance(TERMINAL_POLL_MS);
  await session.tick();
  assert.equal(session.getSnapshot().signingIn, null);
  assert.equal(en(session.getSnapshot().notice.text), "Signed in to acc-401.");
  assert.equal(session.getSnapshot().cards.find((c) => c.id === "acc-401").quota.status, "ok");
  session.close();
});

test("Antigravity Sign-in Terminal follows headless/remote without window.platform and polls with --refresh-identity (with older-CLI fallback)", async () => {
  let signedIn = false;
  let rejectRefreshIdentity = true;

  // Local headless Linux with NO platform reported anywhere -> still passes --no-browser.
  const h = createPanelSessionHarness({
    window: { visible: true, active: true },
    exec: (_cmd, args) => {
      if (args[0] === "status") {
        if (rejectRefreshIdentity && args.includes("--refresh-identity")) {
          return okJson({
            schemaVersion: 1,
            error: { code: "invalid_argument", message: "unknown flag: --refresh-identity", exitCode: 2 },
          }, 2);
        }
        const doc = fixtureJson("status-antigravity-only");
        delete doc.platform;
        doc.headless = true;
        const work = doc.harnesses.antigravity.accounts.find((a) => a.id === "work");
        work.loggedIn = signedIn;
        work.status = signedIn ? "ready" : "needs_auth";
        return okJson(doc);
      }
      if (args[0] === "quota") return ran("quota-antigravity-dual-pool");
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session, cx } = h;
  await session.start();

  session.startSignIn("work", cx);
  assert.deepEqual(h.runCalls.at(-1).args.argv, [
    "herdr-accounts",
    "run",
    "--harness",
    "antigravity",
    "work",
    "--",
    "login",
    "--no-browser",
  ]);

  // First poll attempts --refresh-identity, falls back cleanly on invalid_argument, and completes.
  signedIn = true;
  h.advance(TERMINAL_POLL_MS);
  await session.tick();
  assert.ok(h.execCalls.some((c) => c.args[0] === "status" && c.args.includes("--refresh-identity")));
  assert.equal(session.getSnapshot().signingIn, null);
  assert.equal(en(session.getSnapshot().notice.text), "Signed in to work.");
  assert.ok(
    h.execCalls.some(
      (c) => c.args[0] === "quota" && c.args.includes("--harness") && c.args.includes("antigravity") && c.args.includes("work"),
    ),
  );
  session.close();
});

test("Set-key Terminal through Panel Session: env-to-stored edit launches Set-key with 3s fast-poll and close() cancels watchers cleanly", async () => {
  let keyStored = false;
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-endpoints");
        if (keyStored) {
          const relay = doc.harnesses.claude.accounts.find((a) => a.id === "relay");
          relay.endpoint.keySource = "stored";
          relay.endpoint.keyState = "stored";
          relay.status = "ready";
        }
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      if (args[0] === "endpoint" && args[1] === "edit") {
        return okJson({
          schemaVersion: 1,
          harness: "claude",
          account: "relay",
          created: false,
          endpoint: {
            displayName: "Relay Pro",
            baseUrl: "https://relay.example.com/v1",
            models: { main: "relay/main-x" },
            effort: "max",
            auth: "bearer",
            keySource: "env",
            keyEnv: "RELAY_KEY",
            keyState: "env",
          },
        });
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session, cx } = h;
  await session.start();

  // Edit env-key endpoint while switching keySource -> stored (with effort change):
  // launches echo-off Set-key Terminal and starts 3s fast-poll automatically.
  const relayCard = session.getSnapshot().cards.find((c) => c.id === "relay");
  const original = draftFromAccount(relayCard);
  session.saveEndpoint("edit", { ...original, effort: "max", keySource: "stored" }, original, cx);
  await h.drain();

  assert.equal(h.runCalls.length, 1);
  assert.deepEqual(h.runCalls[0].args.argv, ["herdr-accounts", "endpoint", "set-key", "--harness", "claude", "relay"]);
  assert.equal(session.getSnapshot().settingKey?.accountId, "relay");
  const fastTimer = cx.everyTimers.find((t) => t.ms === TERMINAL_POLL_MS);
  assert.ok(fastTimer && !fastTimer.cancelled, "3s fast-poll starts after env-to-stored edit");

  // close() cancels the fast-poll timer and clears active watcher state.
  session.close();
  assert.equal(fastTimer.cancelled, true);
  assert.equal(session.getSnapshot().settingKey, null);
});

test("launchNewTab through Panel Session targets selected Machine space or opens a new space with resolved executable", async () => {
  const h = createPanelSessionHarness({
    spaces: [LOCAL_SPACE, REMOTE_SPACE],
    machines: [
      { name: null, layout: "ready" },
      { name: "vps", layout: "ready" },
    ],
    focused: { space: "s1", cwd: "/Users/dev/work/app/sub" },
    exec: (_cmd, args, opts) => {
      if (args[0] === "status") {
        return opts?.on === "vps" ? ran("status-linux-remote") : ran("status-multi-healthy");
      }
      if (args[0] === "quota") return ran("quota-healthy-critical");
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session, cx } = h;
  await session.start();

  const localRes = session.launchNewTab("acc2", cx);
  assert.equal(localRes.ok, true);
  assert.equal(h.runCalls[0].name, "tab.new");
  assert.equal(h.runCalls[0].args.space, "s1");
  assert.equal(h.runCalls[0].args.folder, "/Users/dev/work/app/sub");
  assert.deepEqual(h.runCalls[0].args.argv, ["herdr-accounts", "run", "--harness", "claude", "acc2"]);

  await session.selectMachine("vps");
  const remoteRes = session.launchNewTab("default", cx);
  assert.equal(remoteRes.ok, true);
  assert.equal(h.runCalls[1].name, "tab.new");
  assert.equal(h.runCalls[1].args.space, "vps/s9");
  assert.equal(h.runCalls[1].args.folder, "/home/dev/api");
  assert.deepEqual(h.runCalls[1].args.argv, ["herdr-accounts", "run", "--harness", "claude", "default"]);
  session.close();
});
