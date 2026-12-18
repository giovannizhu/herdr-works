// Tests for CLI executable discovery, timeout vs missing vs unreachable classification,
// argv builders, profile name validation, and JSON parsers fed with real recorded
// `herdr-accounts --json` fixtures (see record-fixtures.sh).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as contract from "../mods/account-manager/core/contract.js";
import { localizeMessage } from "../mods/account-manager/core/i18n.js";

const en = (value) => localizeMessage("en", value);

const fixture = (name) =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url)), "utf8");
const ran = (name, code = 0) => ({ code, stdout: fixture(name), stderr: "" });

test("validateProfileName enforces ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$ and rejects reserved names", () => {
  assert.deepEqual(contract.validateProfileName("work"), { ok: true, name: "work" });
  assert.deepEqual(contract.validateProfileName("  team_01-prod  "), { ok: true, name: "team_01-prod" });
  assert.equal(contract.validateProfileName("a".repeat(64)).ok, true);
  assert.equal(contract.validateProfileName("a".repeat(65)).ok, false);

  for (const bad of ["", "   ", "-lead", "_lead", "a/b", "a.b", "has space", "default", "DEFAULT", "selected", "bin", "Bin"]) {
    const res = contract.validateProfileName(bad);
    assert.equal(res.ok, false, `expected ${JSON.stringify(bad)} to be rejected`);
    assert.ok(en(res.message).length > 0);
  }
});

test("executables prefers props.executable, else PATH then ~/.local/bin/herdr-accounts", () => {
  assert.deepEqual(contract.executables({ executable: "/opt/bin/herdr-accounts" }, "/Users/dev", null), [
    "/opt/bin/herdr-accounts",
  ]);
  assert.deepEqual(contract.executables({}, "/Users/dev", null), [
    "herdr-accounts",
    "/Users/dev/.local/bin/herdr-accounts",
  ]);
  assert.deepEqual(contract.executables(null, "/Users/dev/", null), [
    "herdr-accounts",
    "/Users/dev/.local/bin/herdr-accounts",
  ]);
  // Remote Machine must never inherit local /Users/dev path.
  assert.deepEqual(contract.executables({}, "/Users/dev", "vps"), [
    "herdr-accounts",
    "~/.local/bin/herdr-accounts",
  ]);
});

test("runAccountsCli falls back to ~/.local/bin on local missing PATH entry", async () => {
  const calls = [];
  const exec = async (cmd, args, opts) => {
    calls.push([cmd, args, opts]);
    if (cmd === "herdr-accounts") throw new Error("`herdr.exec`: cannot run herdr-accounts: No such file or directory");
    return ran("status-single-default");
  };
  const out = await contract.runAccountsCli(exec, ["herdr-accounts", "/Users/dev/.local/bin/herdr-accounts"], ["status", "--json"]);
  assert.equal(out.missing, undefined);
  assert.equal(out.timedOut, undefined);
  assert.equal(out.executable, "/Users/dev/.local/bin/herdr-accounts");
  assert.deepEqual(calls.map((c) => c[0]), ["herdr-accounts", "/Users/dev/.local/bin/herdr-accounts"]);
});

test("runAccountsCli on remote Machine falls back via $HOME/.local/bin without leaking local home path", async () => {
  const calls = [];
  const exec = async (cmd, args, opts) => {
    calls.push([cmd, args, opts]);
    if (cmd === "herdr-accounts") throw new Error("cannot run herdr-accounts: program not found");
    return ran("status-linux-remote");
  };
  const out = await contract.runAccountsCli(
    exec,
    contract.executables({}, "/Users/dev", "vps"),
    contract.statusArgs(),
    { on: "vps" },
  );
  assert.equal(out.missing, undefined);
  assert.equal(out.executable, "~/.local/bin/herdr-accounts");
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "herdr-accounts");
  assert.deepEqual(calls[0][2], { on: "vps" });
  assert.equal(calls[1][0], "sh");
  assert.equal(calls[1][1][0], "-c");
  assert.ok(!calls[1][1].join(" ").includes("/Users/dev"), "must not leak local home path to remote sh");
  assert.deepEqual(calls[1][2], { on: "vps" });
});

test("runAccountsCli surfaces timeout cleanly without misreporting CLI-missing or retrying alternate paths", async () => {
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, args]);
    throw new Error("`herdr.exec`: herdr-accounts took longer than 30 s and was stopped");
  };
  const out = await contract.runAccountsCli(
    exec,
    ["herdr-accounts", "/Users/dev/.local/bin/herdr-accounts"],
    contract.statusArgs(),
  );
  assert.equal(out.timedOut, true);
  assert.equal(out.missing, undefined);
  assert.equal(out.executable, "herdr-accounts");
  assert.equal(calls.length, 1, "timeout must NEVER retry alternate executable paths");

  const parsed = contract.parseStatusOutcome(out);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.kind, "timed_out");
  assert.match(en(parsed.error.message), /timed out/i);
});

test("runAccountsCli classifies unreachable remote Machine separately from missing CLI", async () => {
  const calls = [];
  const exec = async (cmd) => {
    calls.push(cmd);
    throw new Error("`herdr.exec`: machine vps is unreachable");
  };
  const out = await contract.runAccountsCli(
    exec,
    ["herdr-accounts", "~/.local/bin/herdr-accounts"],
    contract.statusArgs(),
    { on: "vps" },
  );
  assert.equal(out.unreachable, true);
  assert.equal(out.missing, undefined);
  assert.equal(calls.length, 1, "unreachable machine should not retry alternate paths");

  const parsed = contract.parseStatusOutcome(out);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.kind, "unreachable");
});

test("runAccountsCli reports missing when all candidates fail to start", async () => {
  const exec = async () => {
    throw new Error("cannot run program: ENOENT");
  };
  const out = await contract.runAccountsCli(
    exec,
    ["herdr-accounts", "/Users/dev/.local/bin/herdr-accounts"],
    contract.statusArgs(),
  );
  assert.equal(out.missing, true);
  const parsed = contract.parseStatusOutcome(out);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.kind, "missing");
});

test("argv builders match CLI contract, omit --harness by default on status/quota, and removeArgs NEVER passes --force", () => {
  assert.deepEqual(contract.statusArgs(), ["status", "--json"]);
  assert.deepEqual(contract.statusArgs("claude"), ["status", "--harness", "claude", "--json"]);
  assert.deepEqual(contract.quotaArgs(), ["quota", "--all", "--json"]);
  assert.deepEqual(contract.quotaArgs({ harness: "claude", account: "work" }), ["quota", "--harness", "claude", "work", "--json"]);
  assert.deepEqual(contract.quotaArgs({ account: "work" }), ["quota", "work", "--json"]);
  assert.deepEqual(contract.createArgs("work"), ["create", "--harness", "claude", "work", "--json"]);
  assert.deepEqual(contract.syncArgs(), ["sync", "--harness", "claude", "--all", "--json"]);
  assert.deepEqual(contract.syncArgs({ account: "acc2" }), ["sync", "--harness", "claude", "acc2", "--json"]);
  assert.deepEqual(contract.useArgs("acc2"), ["use", "--harness", "claude", "acc2", "--json"]);
  assert.deepEqual(contract.routingShimArgs("install"), ["routing", "shim", "install", "--harness", "claude", "--json"]);
  assert.deepEqual(contract.routingShimArgs("uninstall"), ["routing", "shim", "uninstall", "--harness", "claude", "--json"]);

  // F6 invariant: removeArgs must NEVER include --force even if requested in options.
  const rmArgs = contract.removeArgs("acc2", { force: true });
  assert.deepEqual(rmArgs, ["remove", "--harness", "claude", "acc2", "--yes", "--json"]);
  assert.equal(rmArgs.includes("--force"), false);

  assert.match(contract.shellInitEvalCommand("zsh"), /eval "\$\(herdr-accounts routing shell-init\)"/);
  assert.match(contract.shellInitEvalCommand("fish"), /herdr-accounts routing shell-init --shell fish \| source/);
  assert.match(contract.shellInitEvalCommand("zsh", "claude"), /eval "\$\(herdr-accounts routing shell-init --harness claude\)"/);
  assert.match(contract.shellInitEvalCommand("fish", "antigravity"), /herdr-accounts routing shell-init --harness antigravity --shell fish \| source/);
});

test("parsers decode all recorded status, quota, mutation, routing, and error fixtures", () => {
  const stMulti = contract.parseStatusOutcome(ran("status-multi-healthy"));
  assert.equal(stMulti.ok, true);
  assert.equal(stMulti.status.platform, "macos");
  assert.equal(stMulti.status.harnesses.claude.accounts.length, 3);
  assert.equal(stMulti.status.harnesses.claude.accounts[0].liveSessions.length, 1);

  const stShadow = contract.parseStatusOutcome(ran("status-shim-shadowed"));
  assert.equal(stShadow.ok, true);
  assert.equal(stShadow.status.harnesses.claude.routing.healthy, false);
  assert.equal(stShadow.status.harnesses.claude.routing.warningCode, "shim_shadowed");

  const stPtr = contract.parseStatusOutcome(ran("status-pointer-unresolved"));
  assert.equal(stPtr.ok, true);
  assert.equal(stPtr.status.harnesses.claude.routing.warningCode, "pointer_unresolved");

  const stLinux = contract.parseStatusOutcome(ran("status-linux-remote"));
  assert.equal(stLinux.ok, true);
  assert.equal(stLinux.status.platform, "linux");

  const qMixed = contract.parseQuotaOutcome(ran("quota-mixed-states"));
  assert.equal(qMixed.ok, true);
  const byId = new Map(qMixed.quota.harnesses.claude.accounts.map((a) => [a.id, a]));
  assert.equal(byId.get("default").status, "ok");
  assert.equal(byId.get("acc-stale").status, "stale");
  assert.equal(byId.get("acc-401").errorCode, "auth_expired");
  assert.equal(byId.get("acc-429").status, "rate_limited");
  assert.equal(byId.get("acc-429").retryAfterMs, 600_000);
  assert.equal(byId.get("acc-api").status, "unsupported");
  assert.equal(byId.get("acc-unsigned").errorCode, "not_signed_in");

  // Single-account not_signed_in exits with code 3 while still emitting valid QuotaEnvelope JSON.
  const qMiss = contract.parseQuotaOutcome(ran("quota-single-not-signed-in", 3));
  assert.equal(qMiss.ok, true);
  assert.equal(qMiss.quota.harnesses.claude.accounts[0].status, "unavailable");
  assert.equal(qMiss.quota.harnesses.claude.accounts[0].errorCode, "not_signed_in");

  // Single-account 429 exits with code 4 while still emitting valid QuotaEnvelope JSON.
  const q429 = contract.parseQuotaOutcome(ran("quota-single-429", 4));
  assert.equal(q429.ok, true);
  assert.equal(q429.quota.harnesses.claude.accounts[0].status, "rate_limited");

  const created = contract.parseCreateOutcome(ran("create-work"));
  assert.equal(created.ok, true);
  assert.equal(created.result.account, "work");

  const syncConflict = contract.parseSyncOutcome(ran("sync-unshared-overwritten"));
  assert.equal(syncConflict.ok, true);
  assert.deepEqual(syncConflict.results[0].unshared, ["mystery-dir"]);
  assert.deepEqual(syncConflict.results[0].overwritten, ["outputStyle"]);

  const syncDef = contract.parseSyncOutcome(ran("sync-deferred-live"));
  assert.equal(syncDef.ok, true);
  assert.equal(syncDef.results[0].deferred, "live_session");

  const syncAll = contract.parseSyncOutcome(ran("sync-all"));
  assert.equal(syncAll.ok, true);
  assert.equal(syncAll.results.length, 2);

  const used = contract.parseUseOutcome(ran("use-acc2"));
  assert.equal(used.ok, true);
  assert.equal(used.result.activeAccount, "acc2");

  const rmOk = contract.parseRemoveOutcome(ran("remove-ok"));
  assert.equal(rmOk.ok, true);
  assert.equal(rmOk.result.removed, "work");
  assert.equal(rmOk.result.keychainDeleted, true);
  assert.equal(rmOk.result.secretDeleted, true);
  // An engine that predates secretDeleted reports only keychainDeleted.
  const rmOld = contract.parseRemoveOutcome({ code: 0, stdout: JSON.stringify({ removed: "w", keychainDeleted: true }), stderr: "" });
  assert.equal(rmOld.result.secretDeleted, true);

  const rmRefused = contract.parseRemoveOutcome(ran("remove-refused-in-use", 2));
  assert.equal(rmRefused.ok, false);
  assert.equal(rmRefused.error.code, "profile_in_use");
  assert.equal(rmRefused.error.exitCode, 2);

  const shimInst = contract.parseShimOutcome(ran("routing-shim-install"));
  assert.equal(shimInst.ok, true);
  assert.equal(shimInst.result.installed, true);

  const shimUninst = contract.parseShimOutcome(ran("routing-shim-uninstall"));
  assert.equal(shimUninst.ok, true);
  assert.equal(shimUninst.result.removed, true);

  const errBadName = contract.parseCreateOutcome(ran("error-invalid-name", 2));
  assert.equal(errBadName.ok, false);
  assert.equal(errBadName.error.code, "invalid_profile_name");

  const errOwner = contract.parseSyncOutcome(ran("error-ownership-mismatch", 2));
  assert.equal(errOwner.ok, false);
  assert.equal(errOwner.error.code, "ownership_mismatch");
});

test("all recorded CLI fixtures are schemaVersion 1 JSON with zero OAuth token leakage", () => {
  const dir = fileURLToPath(new URL("./fixtures", import.meta.url));
  const files = readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  assert.ok(files.length >= 20, `expected comprehensive recorded fixtures, found ${files.length}`);

  for (const file of files) {
    const raw = readFileSync(`${dir}/${file}`, "utf8");
    const parsed = JSON.parse(raw);
    assert.equal(parsed.schemaVersion, 1, `${file} must have schemaVersion 1`);
    assert.equal(/sk-ant-|rt-SENTINEL|accessToken|refreshToken/i.test(raw), false, `${file} must contain zero OAuth tokens`);
  }
});

test("an unresolvable Active Pointer keeps its own exit code and status fields instead of reading as Default", () => {
  assert.equal(contract.EXIT_CODES.POINTER_UNRESOLVED, 6);

  const st = contract.parseStatusOutcome(ran("status-pointer-unresolved"));
  assert.equal(st.ok, true);
  const h = st.status.harnesses.claude;
  assert.equal(h.activeAccount, "", "a broken pointer must not be coerced to the Default Account");
  assert.equal(h.activePointer.state, "unresolved");
  assert.equal(h.activePointer.value, "/Users/dev/.claude-profiles/ghost/home");
  assert.match(h.activePointer.detail, /does not map to any Account/);

  const ok = contract.parseStatusOutcome(ran("status-single-default"));
  assert.deepEqual(ok.status.harnesses.claude.activePointer, { state: "ok", value: "default", detail: "" });
  assert.equal(ok.status.harnesses.claude.activeAccount, "default");

  // Status from an older herdr-accounts without activePointer reads as resolved.
  const legacy = JSON.parse(fixture("status-single-default"));
  delete legacy.harnesses.claude.activePointer;
  const old = contract.parseStatusOutcome({ code: 0, stdout: JSON.stringify(legacy), stderr: "" });
  assert.equal(old.status.harnesses.claude.activePointer.state, "ok");
  assert.equal(old.status.harnesses.claude.activeAccount, "default");
});

test("parsers preserve Antigravity capabilities, grouped quota windows, duplicateOf, compatibility, and legacy hook upgrade", () => {
  const multi = contract.parseStatusOutcome(ran("status-multi-harness"));
  assert.equal(multi.ok, true);
  assert.deepEqual(Object.keys(multi.status.harnesses).sort(), ["antigravity", "claude"]);
  assert.equal(multi.status.harnesses.claude.capabilities.apiEndpoints, true);
  assert.equal(multi.status.harnesses.antigravity.capabilities.apiEndpoints, false);
  assert.equal(multi.status.harnesses.antigravity.capabilities.magpieLinks, false);
  assert.deepEqual(multi.status.harnesses.antigravity.compatibility, { compatible: true, code: "", detail: "" });

  const agyOnly = contract.parseStatusOutcome(ran("status-antigravity-only"));
  assert.equal(agyOnly.ok, true);
  assert.deepEqual(Object.keys(agyOnly.status.harnesses), ["antigravity"]);

  const dup = contract.parseStatusOutcome(ran("status-antigravity-duplicate-email"));
  assert.equal(dup.ok, true);
  const dupById = Object.fromEntries(dup.status.harnesses.antigravity.accounts.map((a) => [a.id, a]));
  assert.deepEqual(dupById.default.duplicateOf, ["dup"]);
  assert.deepEqual(dupById.dup.duplicateOf, ["default"]);
  assert.deepEqual(dupById.acc2.duplicateOf, []);

  const incompat = contract.parseStatusOutcome(ran("status-antigravity-incompatible"));
  assert.equal(incompat.ok, true);
  const incompatH = incompat.status.harnesses.antigravity;
  assert.equal(incompatH.compatibility.compatible, false);
  assert.equal(incompatH.compatibility.code, "agy_incompatible");
  const incompatAcc2 = incompatH.accounts.find((a) => a.id === "acc2");
  assert.equal(incompatAcc2.capabilities.canLaunchTab, false);
  assert.equal(incompatAcc2.warningCode, "agy_incompatible");
  assert.ok(incompatAcc2.warningDetail.length > 0);
  assert.equal(incompatH.accounts.find((a) => a.id === "default").capabilities.canLaunchTab, true);

  const legacyHook = contract.parseStatusOutcome(ran("status-antigravity-legacy-hook"));
  assert.equal(legacyHook.ok, true);
  assert.equal(legacyHook.status.harnesses.antigravity.routing.shellHookNeedsUpgrade, true);
  assert.equal(legacyHook.status.harnesses.antigravity.routing.warningCode, "shell_hook_upgrade_needed");

  const hookNeedsUpgrade = contract.parseHookOutcome(ran("hook-status-needs-upgrade"));
  assert.equal(hookNeedsUpgrade.ok, true);
  assert.equal(hookNeedsUpgrade.result.state, "installed");
  assert.equal(hookNeedsUpgrade.result.needsUpgrade, true);
  assert.equal(hookNeedsUpgrade.result.harness, "antigravity");

  const hookUpgraded = contract.parseHookOutcome(ran("hook-upgrade-install"));
  assert.equal(hookUpgraded.ok, true);
  assert.equal(hookUpgraded.result.state, "installed");
  assert.equal(hookUpgraded.result.needsUpgrade, false);
  assert.equal(hookUpgraded.result.changed, true);

  const dualQuota = contract.parseQuotaOutcome(ran("quota-antigravity-dual-pool"));
  assert.equal(dualQuota.ok, true);
  const agyQuota = dualQuota.quota.harnesses.antigravity;
  const defQ = agyQuota.accounts.find((a) => a.id === "default");
  assert.equal(defQ.source, "antigravity-cli");
  assert.equal(defQ.windows.length, 4);
  assert.deepEqual(
    defQ.windows.map((w) => [w.group, w.id, w.label, w.usedPct]),
    [
      ["Gemini Models", "gemini-5h", "5h", 95],
      ["Gemini Models", "gemini-weekly", "weekly", 38],
      ["Claude and GPT models", "3p-5h", "5h", 20],
      ["Claude and GPT models", "3p-weekly", "weekly", 30],
    ],
  );
  assert.equal(agyQuota.suggestion.window.group, "Gemini Models");
  assert.equal(agyQuota.suggestion.toAccount, "acc2");
  assert.equal(agyQuota.suggestion.toUsedPct, 15);
});
