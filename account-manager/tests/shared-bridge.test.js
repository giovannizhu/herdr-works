// Tests for the sanitized cross-mod bridge (`shared("herdr-works.account-manager.state")`).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  SHARED_STATE_KEY,
  LOCAL_MACHINE_KEY,
  machineKey,
  projectSharedState,
  createSharedBridge,
} from "../mods/account-manager/core/shared-bridge.js";
import { parseStatusOutcome } from "../mods/account-manager/core/contract.js";

const fixtureJson = (name) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url)), "utf8"));

test("SHARED_STATE_KEY uses herdr-works namespace and machineKey maps null to local", () => {
  assert.equal(SHARED_STATE_KEY, "herdr-works.account-manager.state");
  assert.equal(machineKey(null), LOCAL_MACHINE_KEY);
  assert.equal(machineKey(""), LOCAL_MACHINE_KEY);
  assert.equal(machineKey("vps"), "vps");
});

test("projectSharedState strictly allowlists non-secret fields and strips tokens/credentials/paths", () => {
  const status = fixtureJson("status-multi-healthy");
  const quota = fixtureJson("quota-healthy-critical");
  // Deliberately inject sensitive fields into raw input to verify strict allowlist stripping.
  status.harnesses.claude.accounts[0].accessToken = "sk-ant-SECRET-SHOULD-NEVER-LEAK";
  status.harnesses.claude.accounts[0].refreshToken = "rt-SECRET-SHOULD-NEVER-LEAK";

  const quotaMap = {};
  for (const q of quota.harnesses.claude.accounts) {
    quotaMap[q.id] = { ...q, fetchedAt: quota.fetchedAt, secret: "Bearer-SECRET" };
  }

  const projected = projectSharedState({
    selectedMachine: null,
    machinesState: {
      local: {
        machine: null,
        statusEnvelope: status,
        lastStatusAt: 1_733_800_000_000,
        quotaByHarness: { claude: quotaMap },
      },
    },
  });

  const serialized = JSON.stringify(projected);
  assert.equal(serialized.includes("SECRET"), false, "zero secrets may enter shared()");
  assert.equal(serialized.includes("credentialSource"), false, "credentialSource must not be published");
  assert.equal(serialized.includes("configDir"), false, "configDir path must not be published");

  const claude = projected.byMachine.local.harnesses.claude;
  assert.equal(claude.activeAccount, "default");
  assert.deepEqual(claude.routing, { mode: "shell-init", healthy: true, warningCode: null });
  assert.equal(claude.accounts.length, 3);

  const def = claude.accounts[0];
  assert.equal(def.id, "default");
  assert.equal(def.kind, "oauth-profile");
  assert.equal(def.status, "ready");
  assert.equal(def.identitySubtitle, "primary@example.com · Personal");
  assert.equal(def.liveSessionCount, 1);
  assert.equal(def.capabilities.canSetDefault, true);
  assert.equal(def.capabilities.canRemove, false);
  assert.equal(def.quota.status, "ok");
  assert.equal(def.quota.windows[0].usedPct, 91);
});

test("createSharedBridge emits only when serialized JSON changes (loop-free)", () => {
  const calls = [];
  const host = {
    setShared(key, value) {
      calls.push([key, value]);
    },
  };
  const bridge = createSharedBridge(host);
  const status = fixtureJson("status-single-default");
  const state = {
    selectedMachine: null,
    machinesState: {
      local: {
        machine: null,
        statusEnvelope: status,
        lastStatusAt: 1000,
        quotaByHarness: {},
      },
    },
  };

  assert.equal(bridge.publish(state), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], SHARED_STATE_KEY);

  // Identical payload must be skipped to guarantee zero render loops.
  assert.equal(bridge.publish(state), false);
  assert.equal(calls.length, 1);

  // Mutating activeAccount triggers a new publish.
  const nextStatus = structuredClone(status);
  nextStatus.harnesses.claude.activeAccount = "acc2";
  assert.equal(
    bridge.publish({
      ...state,
      machinesState: {
        local: { ...state.machinesState.local, statusEnvelope: nextStatus },
      },
    }),
    true,
  );
  assert.equal(calls.length, 2);
});

test("shared state never reports a broken Active Pointer as the Default Account", () => {
  const status = fixtureJson("status-pointer-unresolved");
  const shared = projectSharedState({
    selectedMachine: null,
    machinesState: { [LOCAL_MACHINE_KEY]: { machine: null, statusEnvelope: status, quotaByHarness: {}, lastStatusAt: 1 } },
  });
  const claude = shared.byMachine[LOCAL_MACHINE_KEY].harnesses.claude;
  assert.equal(claude.activeAccount, "");
  assert.equal(claude.routing.warningCode, "pointer_unresolved");
  assert.equal(JSON.stringify(shared).includes("/Users/dev"), false, "no pointer path leaks into shared state");
});

function projectStatus(status, { quotaByHarness = {}, lastStatusAt = 1 } = {}) {
  return projectSharedState({
    selectedMachine: null,
    machinesState: { [LOCAL_MACHINE_KEY]: { machine: null, statusEnvelope: status, quotaByHarness, lastStatusAt } },
  });
}

test("shared state labels every Account: status label first, then the Magpie Preset, then the id", () => {
  const status = fixtureJson("status-magpie-links");
  const accounts = status.harnesses.claude.accounts;
  accounts.find((a) => a.id === "work").label = "Work laptop";
  const shared = projectStatus(status).byMachine[LOCAL_MACHINE_KEY].harnesses.claude.accounts;
  const byId = Object.fromEntries(shared.map((a) => [a.id, a]));

  assert.deepEqual(
    shared.map((a) => [a.id, a.kind, a.label]),
    [
      ["default", "oauth-profile", "Default"],
      ["magpie-alpha", "magpie-link", "alpha"],
      ["magpie-beta", "magpie-link", "beta"],
      ["work", "oauth-profile", "Work laptop"],
    ],
  );
  assert.equal(byId.default.isDefault, true);
});

test("an Account of a kind the mod does not know keeps its kind and status label", () => {
  const status = fixtureJson("status-single-default");
  status.harnesses.claude.accounts.push({
    id: "my-endpoint",
    kind: "api-endpoint",
    status: "ready",
    label: "My endpoint",
    capabilities: { canLaunchTab: true },
    liveSessions: [],
  });
  const acc = projectStatus(status).byMachine[LOCAL_MACHINE_KEY].harnesses.claude.accounts.at(-1);
  assert.equal(acc.kind, "api-endpoint");
  assert.equal(acc.label, "My endpoint");
});

test("shared state lists each Live Session with its owning Account and no folder", () => {
  const status = fixtureJson("status-multi-healthy");
  status.harnesses.claude.accounts[1].liveSessions = [
    { pid: 51234, sessionId: "0195b8c0-0000-7000-8000-000000000002", cwd: "/Users/alice/my-app" },
  ];
  const claude = projectStatus(status).byMachine[LOCAL_MACHINE_KEY].harnesses.claude;

  assert.deepEqual(claude.liveSessions, [
    { pid: 41820, sessionId: "0195b8c0-0000-7000-8000-000000000001", accountId: "default" },
    { pid: 51234, sessionId: "0195b8c0-0000-7000-8000-000000000002", accountId: "acc2" },
  ]);
  assert.equal(JSON.stringify(claude).includes("/Users/"), false, "no session folder enters shared state");
  // Existing per-Account fields are unchanged.
  assert.equal(claude.accounts[0].liveSessionCount, 1);
  assert.equal(claude.accounts[1].liveSessionCount, 1);
});

test("an API Endpoint Account's display name reaches shared state as its label, with the id as fallback", () => {
  const status = fixtureJson("status-endpoints");
  // herdr-accounts reports the display name as `label` (e2e: TestAPIEndpointWithEnvKeyLaunchesWithEndpointKeyAndModels);
  // an endpoint saved without a display name reports no label.
  for (const acc of status.harnesses.claude.accounts) {
    if (acc.kind === "api-endpoint" && acc.id !== "pending") acc.label = acc.endpoint.displayName;
    if (acc.id === "pending") delete acc.label;
  }
  const parsed = parseStatusOutcome({ code: 0, stdout: JSON.stringify(status), stderr: "" });
  assert.equal(parsed.ok, true);
  const accounts = projectStatus(parsed.status).byMachine[LOCAL_MACHINE_KEY].harnesses.claude.accounts;
  const labels = Object.fromEntries(accounts.map((a) => [a.id, [a.kind, a.label]]));
  assert.deepEqual(labels.relay, ["api-endpoint", "Relay Pro"]);
  assert.deepEqual(labels.pending, ["api-endpoint", "pending"]);
});

test("shared state publishes harnesses.antigravity with additive window group and liveSessions without breaking Claude", () => {
  const status = fixtureJson("status-multi-harness");
  const quota = fixtureJson("quota-multi-harness");
  status.harnesses.antigravity.accounts[1].liveSessions = [
    { pid: 61234, sessionId: "", cwd: "/Users/dev/secret-project" },
  ];
  const claudeQ = Object.fromEntries(quota.harnesses.claude.accounts.map((a) => [a.id, { ...a, fetchedAt: quota.fetchedAt }]));
  const agyQ = Object.fromEntries(quota.harnesses.antigravity.accounts.map((a) => [a.id, { ...a, fetchedAt: quota.fetchedAt }]));

  const shared = projectStatus(status, { quotaByHarness: { claude: claudeQ, antigravity: agyQ } });
  const serialized = JSON.stringify(shared);
  assert.equal(serialized.includes("secret-project"), false, "session cwd must never enter shared state");
  assert.equal(serialized.includes(".gemini"), false, "profile paths must never enter shared state");

  const claude = shared.byMachine[LOCAL_MACHINE_KEY].harnesses.claude;
  assert.equal(claude.accounts[0].quota.source, "anthropic-oauth");
  assert.equal("group" in claude.accounts[0].quota.windows[0], false, "ungrouped Claude windows stay backward-compatible");

  const agy = shared.byMachine[LOCAL_MACHINE_KEY].harnesses.antigravity;
  assert.equal(agy.id, "antigravity");
  assert.equal(agy.displayName, "Antigravity");
  assert.equal(agy.activeAccount, "default");
  assert.deepEqual(agy.liveSessions, [{ pid: 61234, sessionId: "", accountId: "acc2" }]);
  assert.equal(agy.accounts[0].quota.source, "antigravity-cli");
  assert.deepEqual(
    agy.accounts[0].quota.windows.map((w) => [w.group, w.id, w.usedPct]),
    [
      ["Gemini Models", "gemini-5h", 95],
      ["Gemini Models", "gemini-weekly", 38],
      ["Claude and GPT models", "3p-5h", 20],
      ["Claude and GPT models", "3p-weekly", 30],
    ],
  );
});
