// Behavioral tests for the consolidated Routing module (`core/routing.js`)
// and its integration through the shared Panel Session seam:
// - Single-source-of-truth probe interpretation (`interpretRoutingProbe`)
// - Routing Health + unresolved Active Pointer + inactive Shell Hook agreement
// - Single context-change synchronization (`sync`) across tab/harness/machine/tick/refresh
// - Sibling-Harness cache invalidation on enable / upgrade / disable
// - PATH Shim install (healthy & shadowed) and uninstall per Harness
// - In-flight progress notifications (`onProgress`) during hook load and write

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  interpretRoutingProbe,
  projectRoutingView,
  projectBrokenPointer,
  hookInactiveReason,
} from "../mods/account-manager/core/routing.js";
import { EXPECTED_CLI_VERSION } from "../mods/account-manager/core/contract.js";
import { createTranslator, localizeMessage } from "../mods/account-manager/core/i18n.js";
import {
  createPanelSessionHarness,
  fixtureJson,
  okJson,
  ran,
} from "./helpers/panel-session-harness.js";

const en = (value) => localizeMessage("en", value);

test("interpretRoutingProbe is the single source of truth shared by Routing Health and Shell Hook inactive reason", () => {
  // Legacy claudeCommandType falls back into unified commandType.
  const legacyAlias = interpretRoutingProbe({
    mode: "shell-init",
    shell: "zsh",
    shellProbed: true,
    shellHookActive: false,
    claudeCommandType: "alias",
  });
  assert.equal(legacyAlias.shellProbed, true);
  assert.equal(legacyAlias.shellHookActive, false);
  assert.equal(legacyAlias.hookProbedInactive, true);
  assert.equal(legacyAlias.commandType, "alias");
  assert.equal(legacyAlias.shellHookNeedsUpgrade, false);

  // Canonical commandType takes precedence over legacy claudeCommandType for multi-Harness / future Harnesses.
  const codexFn = interpretRoutingProbe({
    mode: "shell-init",
    shell: "bash",
    shellProbed: true,
    shellHookActive: false,
    commandType: "function",
    claudeCommandType: "alias",
  });
  assert.equal(codexFn.commandType, "function");
  assert.equal(codexFn.hookProbedInactive, true);

  // Both warningCode and shellHookNeedsUpgrade normalize into one boolean flag.
  const upgradeByWarning = interpretRoutingProbe({
    mode: "explicit-only",
    shell: "zsh",
    warningCode: "shell_hook_upgrade_needed",
  });
  assert.equal(upgradeByWarning.shellHookNeedsUpgrade, true);

  // Projection and inactive-reason agree: an upgradeable legacy block shows upgrade warning, not inactive reason.
  const upgradeView = projectRoutingView(
    { id: "antigravity", routing: { mode: "explicit-only", shell: "zsh", warningCode: "shell_hook_upgrade_needed" } },
    createTranslator("en"),
  );
  assert.equal(upgradeView.healthKind, "warning");
  assert.equal(upgradeView.shellHookNeedsUpgrade, true);
  assert.equal(
    hookInactiveReason("installed", "/Users/dev/.zshrc", {
      mode: "explicit-only",
      shell: "zsh",
      shellProbed: true,
      shellHookActive: false,
      warningCode: "shell_hook_upgrade_needed",
    }, "", { harnessId: "antigravity" }),
    null,
    "legacy block needing upgrade never emits a conflicting inactiveReason",
  );

  // Probed-inactive shell hook flags warning in Routing Health and names the conflicting command in hookInactiveReason.
  const inactiveRaw = { mode: "shell-init", shell: "zsh", shellProbed: true, shellHookActive: false, commandType: "alias" };
  const inactiveView = projectRoutingView({ id: "antigravity", routing: inactiveRaw }, createTranslator("en"));
  assert.equal(inactiveView.healthKind, "warning");
  assert.match(inactiveView.subtitle, /`agy`/);
  assert.match(en(hookInactiveReason("installed", "/Users/dev/.zshrc", inactiveRaw, "", { harnessId: "antigravity" })), /alias named agy/);
});

test("Panel Session synchronizes Shell Hook state via one context-sync path with caching, sibling invalidation, and forced refresh", async () => {
  let upgraded = false;
  let hookSupported = true;
  let claudeHookState = "installed";
  const hookStatusCalls = [];

  const h = createPanelSessionHarness({
    machines: [
      { name: null, layout: "ready" },
      { name: "vps", layout: "ready" },
    ],
    exec: (_cmd, args, opts) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-antigravity-legacy-hook");
        doc.cliVersion = EXPECTED_CLI_VERSION;
        if (upgraded) {
          doc.harnesses.antigravity.routing.mode = "shell-init";
          doc.harnesses.antigravity.routing.shellHookDetected = true;
          doc.harnesses.antigravity.routing.shellHookActive = true;
          doc.harnesses.antigravity.routing.shellProbed = true;
          doc.harnesses.antigravity.routing.commandType = "function";
          doc.harnesses.antigravity.routing.shellHookNeedsUpgrade = false;
          doc.harnesses.antigravity.routing.warningCode = null;
          doc.harnesses.antigravity.routing.warningDetail = null;
        }
        return okJson(doc);
      }
      if (args[0] === "quota") return ran("quota-multi-harness");
      if (args[0] === "routing" && args[1] === "hook") {
        const hIdx = args.indexOf("--harness");
        const harness = hIdx >= 0 ? args[hIdx + 1] : "claude";
        const machine = opts?.on ?? null;
        if (args[2] === "status") {
          hookStatusCalls.push({ machine, harness });
          if (!hookSupported) {
            return {
              code: 2,
              stdout: JSON.stringify({
                schemaVersion: 1,
                error: { code: "unknown_command", message: 'unknown routing subcommand "hook"', exitCode: 2 },
              }),
              stderr: "",
            };
          }
          if (harness === "antigravity" && !upgraded) return ran("hook-status-needs-upgrade");
          if (harness === "claude") return ran(`hook-status-${claudeHookState}`);
          return ran("hook-status-installed");
        }
        if (args[2] === "install") {
          upgraded = true;
          claudeHookState = "installed";
          return ran("hook-upgrade-install");
        }
        if (args[2] === "uninstall") {
          claudeHookState = "absent";
          return ran("hook-uninstall");
        }
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });

  const { session, cx } = h;
  await session.start();
  // Accounts tab performs zero hook probes.
  assert.equal(hookStatusCalls.length, 0);

  // 1. Entering Routing tab syncs local Claude once.
  await session.selectTab("routing");
  assert.deepEqual(hookStatusCalls, [{ machine: null, harness: "claude" }]);
  assert.equal(session.getSnapshot().shellHook.state, "installed");

  // 2. Ticking while cached on Routing does not duplicate cached hook status probes.
  await session.tick();
  assert.equal(hookStatusCalls.length, 1, "cached (local, claude) skips redundant hook probes on tick");

  // 3. Switching to remote Machine loads remote Machine's hook state independently.
  await session.selectMachine("vps");
  assert.deepEqual(hookStatusCalls.at(-1), { machine: "vps", harness: "claude" });
  const callsAfterVps = hookStatusCalls.length;

  // Returning to local Machine reuses local cache.
  await session.selectMachine(null);
  assert.equal(hookStatusCalls.length, callsAfterVps, "returning to cached Machine skips redundant hook probe");

  // 4. Switching to Antigravity on local loads Antigravity's legacy upgrade state.
  await session.selectHarness("antigravity");
  assert.deepEqual(hookStatusCalls.at(-1), { machine: null, harness: "antigravity" });
  assert.equal(session.getSnapshot().shellHook.needsUpgrade, true);

  // 5. Upgrading Antigravity invalidates sibling Claude on local (but NOT on vps!).
  assert.equal(await session.upgradeShellHook(), true);
  const callsAfterUpgrade = hookStatusCalls.length;

  // Switching back to local Claude automatically reloads Claude's invalidated cache!
  await session.selectHarness("claude");
  assert.equal(hookStatusCalls.length, callsAfterUpgrade + 1, "sibling Claude on same Machine was invalidated and reloaded");
  assert.deepEqual(hookStatusCalls.at(-1), { machine: null, harness: "claude" });

  // Disabling on local Claude invalidates sibling Antigravity on local too.
  assert.equal(await session.disableShellHook(), true);
  const callsAfterDisable = hookStatusCalls.length;
  await session.selectHarness("antigravity");
  assert.equal(hookStatusCalls.length, callsAfterDisable + 1, "disableShellHook invalidates sibling Harness on same Machine");
  assert.deepEqual(hookStatusCalls.at(-1), { machine: null, harness: "antigravity" });
  await session.selectHarness("claude");

  // Switching to vps Claude still hits vps cache (sibling invalidation is Machine-scoped).
  const callsBeforeVpsReturn = hookStatusCalls.length;
  await session.selectMachine("vps");
  assert.equal(hookStatusCalls.length, callsBeforeVpsReturn, "other Machine's cache is untouched");

  // Remote Machine in `loading` layout skips hook probes on tick until it becomes `ready`.
  h.host.setMachines([
    { name: null, layout: "ready" },
    { name: "vps", layout: "ready" },
    { name: "cold-box", layout: "loading" },
  ]);
  const callsBeforeCold = hookStatusCalls.length;
  await session.selectMachine("cold-box");
  await session.tick();
  assert.equal(hookStatusCalls.length, callsBeforeCold, "loading Machine skips hook status probe");
  h.host.setMachines([
    { name: null, layout: "ready" },
    { name: "vps", layout: "ready" },
    { name: "cold-box", layout: "ready" },
  ]);
  await session.tick();
  assert.equal(hookStatusCalls.length, callsBeforeCold + 1, "tick syncs hook status once Machine becomes ready");
  assert.deepEqual(hookStatusCalls.at(-1), { machine: "cold-box", harness: "claude" });

  // 6. Explicit refreshAll() forces a fresh reload even when cached.
  await session.selectMachine(null);
  claudeHookState = "absent";
  const callsBeforeRefresh = hookStatusCalls.length;
  await session.refreshAll();
  assert.equal(hookStatusCalls.length, callsBeforeRefresh + 1, "refreshAll forces hook status reload");
  assert.equal(session.getSnapshot().shellHook.state, "absent");

  // 7. Unsupported engine is cached across ticks until an explicit refreshAll retries it.
  hookSupported = false;
  await session.refreshAll();
  assert.equal(session.getSnapshot().shellHook.supported, false);
  const callsAfterUnsupported = hookStatusCalls.length;
  await session.tick();
  await session.selectTab("accounts");
  await session.selectTab("routing");
  assert.equal(hookStatusCalls.length, callsAfterUnsupported, "unsupported engine is not re-probed until forced refresh");

  // After CLI upgrade, refreshAll re-probes and restores support.
  hookSupported = true;
  await session.refreshAll();
  assert.equal(session.getSnapshot().shellHook.supported, true);
  assert.equal(session.getSnapshot().shellHook.state, "absent");

  // Progress notifications fire during async hook operations via cx.
  const paintsBefore = cx.notifyCount;
  session.enableShellHook(cx);
  await h.drain();
  assert.ok(cx.notifyCount >= paintsBefore + 2, "enableShellHook notifies progress and completion via cx");

  session.close();
});

test("Panel Session routes PATH Shim install/uninstall and unresolved Active Pointer recovery through consolidated Routing", async () => {
  let statusMode = "unresolved";
  let precedesInPath = false;

  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") {
        if (statusMode === "unresolved") return ran("status-pointer-unresolved");
        if (statusMode === "shadowed") return ran("status-antigravity-shim-shadowed");
        return ran("status-multi-harness");
      }
      if (args[0] === "quota") return ran("quota-multi-harness");
      if (args[0] === "use") {
        statusMode = "multi";
        return ran("use-default");
      }
      if (args[0] === "routing" && args[1] === "shim" && args[2] === "install") {
        statusMode = precedesInPath ? "multi" : "shadowed";
        const doc = fixtureJson("routing-shim-install-antigravity");
        doc.precedesInPath = precedesInPath;
        return okJson(doc);
      }
      if (args[0] === "routing" && args[1] === "shim" && args[2] === "uninstall") {
        statusMode = "multi";
        return ran("routing-shim-uninstall-antigravity");
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });

  const { session } = h;
  await session.start();

  // Unresolved Active Pointer surfaces both Routing Health warning and one-step brokenPointer recovery.
  const unresolvedSnap = session.getSnapshot();
  assert.equal(unresolvedSnap.routing.healthKind, "warning");
  assert.equal(unresolvedSnap.routing.warningCode, "pointer_unresolved");
  assert.equal(unresolvedSnap.brokenPointer?.recovery.accountId, "default");
  assert.equal(projectBrokenPointer({ activePointer: { state: "ok" } }), null);

  // Recovering to Default clears brokenPointer.
  await session.useAccount("default");
  assert.equal(session.getSnapshot().brokenPointer, null);

  // Switch to Antigravity and install shadowed shim -> warning notice naming `agy`.
  await session.selectHarness("antigravity");
  await session.installShim();
  const shadowedNotice = session.getSnapshot().notice;
  assert.equal(shadowedNotice.level, "warning");
  assert.match(en(shadowedNotice.text), /another agy precedes it in PATH/);
  const shimInstallCall = h.execCalls.find((c) => c.args[0] === "routing" && c.args[1] === "shim" && c.args[2] === "install");
  assert.deepEqual(shimInstallCall.args, ["routing", "shim", "install", "--harness", "antigravity", "--json"]);

  // Install healthy shim -> success notice naming shimPath.
  precedesInPath = true;
  await session.installShim();
  assert.equal(session.getSnapshot().notice.level, "success");
  assert.match(en(session.getSnapshot().notice.text), /Installed PATH Shim at/);

  // Uninstall shim -> success notice.
  await session.uninstallShim();
  assert.equal(session.getSnapshot().notice.level, "success");
  assert.equal(en(session.getSnapshot().notice.text), "Removed PATH Shim.");

  session.close();
});

test("Shell Hook sync refreshes on entering Routing tab or switching Harness, and always retries cached errors", async () => {
  let claudeHookState = "installed";
  let antigravityUpgraded = false;
  let failHookStatus = false;
  const hookStatusCalls = [];

  const h = createPanelSessionHarness({
    machines: [
      { name: null, layout: "ready" },
      { name: "vps", layout: "ready" },
    ],
    exec: (_cmd, args, opts) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-antigravity-legacy-hook");
        doc.cliVersion = EXPECTED_CLI_VERSION;
        return okJson(doc);
      }
      if (args[0] === "quota") return ran("quota-multi-harness");
      if (args[0] === "routing" && args[1] === "hook" && args[2] === "status") {
        const hIdx = args.indexOf("--harness");
        const harness = hIdx >= 0 ? args[hIdx + 1] : "claude";
        hookStatusCalls.push({ machine: opts?.on ?? null, harness });
        if (failHookStatus) {
          return okJson(
            { schemaVersion: 1, error: { code: "io_error", message: "transient rc read failure", exitCode: 1 } },
            1,
          );
        }
        if (harness === "antigravity") {
          return antigravityUpgraded ? ran("hook-status-installed") : ran("hook-status-needs-upgrade");
        }
        return ran(`hook-status-${claudeHookState}`);
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });

  const { session } = h;
  await session.start();

  // Enter Routing tab: loads initial Claude state.
  await session.selectTab("routing");
  assert.equal(session.getSnapshot().shellHook.state, "installed");

  // External rc edit while on Accounts tab: re-entering Routing tab refreshes stale cache.
  await session.selectTab("accounts");
  claudeHookState = "absent";
  await session.selectTab("routing");
  assert.equal(session.getSnapshot().shellHook.state, "absent", "entering Routing tab refreshes cached Shell Hook state");

  // Switching Harness while on Routing refreshes cached Harness state too.
  await session.selectHarness("antigravity");
  assert.equal(session.getSnapshot().shellHook.needsUpgrade, true);
  await session.selectHarness("claude");
  antigravityUpgraded = true;
  await session.selectHarness("antigravity");
  assert.equal(
    session.getSnapshot().shellHook.needsUpgrade,
    false,
    "switching Harness on Routing refreshes cached Shell Hook state",
  );

  // Transient error on a Harness is always retried by sync() (including on tick and Machine return).
  failHookStatus = true;
  await session.selectHarness("claude");
  assert.equal(session.getSnapshot().shellHook.error, "transient rc read failure");

  failHookStatus = false;
  claudeHookState = "installed";
  const callsBeforeRetry = hookStatusCalls.length;
  await session.tick();
  assert.equal(hookStatusCalls.length, callsBeforeRetry + 1, "tick retries cached st.error automatically");
  assert.equal(session.getSnapshot().shellHook.error, null);
  assert.equal(session.getSnapshot().shellHook.state, "installed");

  // Once healthy and cached again, subsequent tick skips redundant probes.
  const callsAfterRecovery = hookStatusCalls.length;
  await session.tick();
  assert.equal(hookStatusCalls.length, callsAfterRecovery, "healthy cached state skips redundant tick probes");

  session.close();
});
