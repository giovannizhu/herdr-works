// Enable / Disable Shell Hook on the Routing tab, through the Panel Session
// seam: the snapshot's `shellHook` block and the enableShellHook /
// disableShellHook / upgradeShellHook actions, against the shared test harness
// answering `routing hook` and `status` the way the engine does (hook-*.json
// fixtures mirror real `routing hook --json` output with generic paths).

import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPECTED_CLI_VERSION } from "../mods/account-manager/core/contract.js";
import { localizeMessage } from "../mods/account-manager/core/i18n.js";
import { createPanelSessionHarness, fixture, fixtureJson, okJson, ran } from "./helpers/panel-session-harness.js";

const en = (value) => localizeMessage("en", value);

// status-single-default with the routing fields a given hook state produces.
function statusDoc(routing = {}) {
  const doc = fixtureJson("status-single-default");
  doc.cliVersion = EXPECTED_CLI_VERSION;
  doc.harnesses.claude.routing = { ...doc.harnesses.claude.routing, shell: "zsh", ...routing };
  return doc;
}

const ACTIVE = { mode: "shell-init", shellHookDetected: true, shellHookActive: true, shellProbed: true, claudeCommandType: "function" };

function createHookHarness({
  hook,
  routing = () => ({}),
  hookUnsupported = false,
  machines = [{ name: null, layout: "ready" }],
  execOverride = null,
  installCli = async () => ({ ok: true, executable: "/Users/dev/.local/bin/herdr-accounts" }),
} = {}) {
  let hookState = hook ?? "absent";
  const baseExec = async (cmd, args, opts) => {
    if (args[0] === "status") return okJson(statusDoc(routing(hookState)));
    if (args[0] === "quota") return ran("quota-single-ok");
    if (args[0] === "routing" && args[1] === "hook") {
      if (hookUnsupported) {
        return okJson(
          { schemaVersion: 1, error: { code: "unknown_command", message: 'unknown routing subcommand "hook"', exitCode: 2 } },
          2,
        );
      }
      if (args[2] === "install") {
        if (hookState === "manual") return ran("hook-status-manual");
        hookState = "installed";
        return ran("hook-install");
      }
      if (args[2] === "uninstall") {
        if (hookState === "manual") return ran("hook-status-manual");
        hookState = "absent";
        return ran("hook-uninstall");
      }
      return ran(`hook-status-${hookState}`);
    }
    throw new Error(`unexpected exec: ${cmd} ${args.join(" ")}`);
  };

  return createPanelSessionHarness({
    machines,
    spaces: [{ id: "s1", name: "app", folder: "/Users/dev/app", machine: null, active: true }],
    focused: { space: "s1", cwd: "/Users/dev/app" },
    installCli,
    exec: (cmd, args, opts) => (execOverride ? execOverride(cmd, args, opts, baseExec) : baseExec(cmd, args, opts)),
  });
}

const hookCalls = (h) => h.execCalls.filter((c) => c.args[0] === "routing" && c.args[1] === "hook");

async function openRouting(opts = {}) {
  const h = createHookHarness(opts);
  await h.session.start();
  await h.session.selectTab("routing");
  return h;
}

test("the Routing tab shows the file and the exact block before Enable is clicked", async () => {
  const h = await openRouting();
  const s = h.session.getSnapshot().shellHook;
  assert.equal(s.supported, true);
  assert.equal(s.state, "absent");
  assert.equal(s.file, "/Users/dev/.zshrc");
  assert.equal(
    s.block,
    '# >>> herdr-accounts shell hook >>>\n[ -x "$HOME/.local/bin/herdr-accounts" ] && eval "$("$HOME/.local/bin/herdr-accounts" routing shell-init --shell zsh)"\n# <<< herdr-accounts shell hook <<<',
  );
  assert.equal(s.canEnable, true);
  assert.equal(s.canDisable, false);
  // Status is read-only and asks for the shell Routing Health probed.
  assert.deepEqual(hookCalls(h).map((x) => x.args), [["routing", "hook", "status", "--harness", "claude", "--shell", "zsh", "--json"]]);
});

test("Enable writes the block, says it takes effect in new shells, and re-runs Routing Health", async () => {
  const h = await openRouting({ routing: (state) => (state === "installed" ? ACTIVE : {}) });
  const statusRunsBefore = h.execCalls.filter((x) => x.args[0] === "status").length;

  assert.equal(await h.session.enableShellHook(), true);

  assert.deepEqual(hookCalls(h).at(-1).args, ["routing", "hook", "install", "--harness", "claude", "--shell", "zsh", "--json"]);
  assert.ok(h.execCalls.filter((x) => x.args[0] === "status").length > statusRunsBefore, "Routing Health re-ran");
  const snap = h.session.getSnapshot();
  assert.equal(snap.shellHook.state, "installed");
  assert.equal(snap.shellHook.canDisable, true);
  assert.equal(snap.shellHook.message.level, "success");
  assert.match(en(snap.shellHook.message.text), /Added to \/Users\/dev\/\.zshrc\. Takes effect in new shells\./);
  assert.equal(snap.shellHook.inactiveReason, null);
  assert.equal(snap.routing.mode, "shell-init");
});

test("a written hook that a new shell does not load says why", async () => {
  const cases = [
    [{ shellHookDetected: true, shellHookActive: false, shellProbed: true, claudeCommandType: "alias" }, /alias named claude/],
    [{ shellHookDetected: true, shellHookActive: false, shellProbed: true, claudeCommandType: "function" }, /another claude function/i],
    [{ shellHookDetected: true, shellHookActive: false, shellProbed: true, claudeCommandType: "file" }, /does not load \/Users\/dev\/\.zshrc/],
    [{ shellHookDetected: true, shellHookActive: false, shellProbed: false, claudeCommandType: "" }, /could not start a new shell/i],
  ];
  for (const [routing, reason] of cases) {
    const h = await openRouting({ routing: (state) => (state === "installed" ? routing : {}) });
    await h.session.enableShellHook();
    const s = h.session.getSnapshot().shellHook;
    assert.equal(s.state, "installed");
    assert.match(en(s.inactiveReason), reason);
    assert.equal(s.message.level, "warning");
  }
});

test("bash reports when a login shell will not read .bashrc", async () => {
  const h = await openRouting({
    routing: () => ({}),
    execOverride: async (cmd, args, opts, base) => {
      const out = await base(cmd, args, opts);
      if (args[1] === "hook" && args[2] === "install") {
        const doc = JSON.parse(out.stdout);
        doc.shell = "bash";
        doc.file = "/Users/dev/.bashrc";
        doc.hint = "~/.bash_profile does not source ~/.bashrc, so login shells skip the hook.";
        return okJson(doc);
      }
      return out;
    },
  });
  await h.session.enableShellHook();
  assert.match(h.session.getSnapshot().shellHook.hint, /bash_profile does not source/);
});

test("a bash hook in .bashrc that no login profile loads says so as the reason", async () => {
  const hint = "Login shells read ~/.profile, which does not load ~/.bashrc, so the hook is not active there. Add `[ -r ~/.bashrc ] && . ~/.bashrc` to ~/.profile.";
  const notLoaded = { shellHookDetected: true, shellHookActive: false, shellProbed: true, claudeCommandType: "file" };
  const h = await openRouting({
    routing: (state) => (state === "installed" ? notLoaded : {}),
    execOverride: async (cmd, args, opts, base) => {
      const out = await base(cmd, args, opts);
      if (args[1] === "hook" && (args[2] === "install" || args[2] === "status")) {
        const doc = JSON.parse(out.stdout);
        Object.assign(doc, { shell: "bash", file: "/Users/dev/.bashrc", hint });
        return okJson(doc);
      }
      return out;
    },
  });
  await h.session.enableShellHook();
  const s = h.session.getSnapshot().shellHook;
  assert.equal(s.inactiveReason, hint);
  assert.equal(s.hint, "", "the hint is not repeated under the reason");
  assert.equal(s.message.level, "warning");
});

test("Disable removes only the block and reports it", async () => {
  const h = await openRouting({ hook: "installed", routing: (state) => (state === "installed" ? ACTIVE : {}) });
  assert.equal(h.session.getSnapshot().shellHook.canDisable, true);

  assert.equal(await h.session.disableShellHook(), true);

  assert.deepEqual(hookCalls(h).at(-1).args, ["routing", "hook", "uninstall", "--harness", "claude", "--shell", "zsh", "--json"]);
  const s = h.session.getSnapshot().shellHook;
  assert.equal(s.state, "absent");
  assert.equal(s.canEnable, true);
  assert.match(en(s.message.text), /Removed from \/Users\/dev\/\.zshrc\. Open shells keep it until they exit\./);
});

test("a hook added by hand offers no button and names the file", async () => {
  const h = await openRouting({ hook: "manual", routing: () => ACTIVE });
  const s = h.session.getSnapshot().shellHook;
  assert.equal(s.state, "manual");
  assert.equal(s.manualFile, "/Users/dev/.zprofile");
  assert.equal(s.canEnable, false);
  assert.equal(s.canDisable, false);
});

test("an engine without `routing hook` keeps the Routing tab as it was", async () => {
  const h = await openRouting({ hookUnsupported: true });
  const s = h.session.getSnapshot().shellHook;
  assert.equal(s.supported, false);
  assert.equal(s.canEnable, false);
  assert.equal(s.error, null);
  assert.ok(h.session.getSnapshot().routing.shellInitCommand.includes("routing shell-init"));
});

test("a failed write shows the engine's error and leaves the state alone", async () => {
  const h = await openRouting({
    execOverride: async (cmd, args, opts, base) => {
      if (args[1] === "hook" && args[2] === "install") {
        return okJson(
          { schemaVersion: 1, error: { code: "hook_block_malformed", message: "/Users/dev/.zshrc has a start marker without an end marker", exitCode: 1 } },
          1,
        );
      }
      return base(cmd, args, opts);
    },
  });
  assert.equal(await h.session.enableShellHook(), false);
  const s = h.session.getSnapshot().shellHook;
  assert.equal(s.state, "absent");
  assert.match(s.error, /start marker without an end marker/);
  assert.equal(s.busy, false);
});

test("the hook follows the selected Machine", async () => {
  const h = await openRouting({ machines: [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }] });
  await h.session.selectMachine("vps");
  await h.session.enableShellHook();
  const install = hookCalls(h).find((x) => x.args[2] === "install");
  assert.deepEqual(install.opts, { on: "vps" });
});

test("installing the executable never enables the Shell Hook", async () => {
  let installed = false;
  const h = createHookHarness({
    execOverride: async (cmd, args, opts, base) => {
      if (!installed) throw new Error("cannot run program: ENOENT");
      return base(cmd, args, opts);
    },
    installCli: async () => {
      installed = true;
      return { ok: true, executable: "/Users/dev/.local/bin/herdr-accounts" };
    },
  });
  await h.session.start();
  assert.equal(await h.session.installCli(), true);
  await h.session.selectTab("routing");
  assert.ok(hookCalls(h).every((x) => x.args[2] === "status"), "only read-only hook status ran");
});

test("Routing Health warns when the hook is written but a new shell does not run it", async () => {
  const h = await openRouting({
    hook: "installed",
    routing: () => ({ mode: "shell-init", shellHookDetected: true, shellHookActive: false, shellProbed: true, claudeCommandType: "alias" }),
  });
  const r = h.session.getSnapshot().routing;
  assert.equal(r.healthKind, "warning");
  assert.match(r.title, /Shell Hook not in effect/);
});

test("a message from an earlier click goes away once Refresh finds a different state", async () => {
  const h = await openRouting({ hook: "installed", routing: (state) => (state === "installed" ? ACTIVE : {}) });
  await h.session.disableShellHook();
  assert.match(en(h.session.getSnapshot().shellHook.message.text), /Removed from/);
  await h.session.enableShellHook();
  await h.session.disableShellHook();
  // Someone writes the hook again outside the panel, then Refresh.
  await h.host.exec("herdr-accounts", ["routing", "hook", "install", "--harness", "claude", "--json"], {});
  await h.session.refreshAll();
  const s = h.session.getSnapshot().shellHook;
  assert.equal(s.state, "installed");
  assert.equal(s.message, null);
});

test("Shell Hook state is tracked per (machine, harness) and surfaces legacy Claude-only upgrade action for Antigravity", async () => {
  let upgraded = false;
  const h = createPanelSessionHarness({
    spaces: [{ id: "s1", name: "app", folder: "/Users/dev/app", machine: null, active: true }],
    focused: { space: "s1", cwd: "/Users/dev/app" },
    exec: async (cmd, args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-antigravity-legacy-hook");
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
        if (args[2] === "status") {
          if (harness === "antigravity" && !upgraded) return ran("hook-status-needs-upgrade");
          return ran("hook-status-installed");
        }
        if (args[2] === "install") {
          upgraded = true;
          return ran("hook-upgrade-install");
        }
      }
      throw new Error(`unexpected exec: ${cmd} ${args.join(" ")}`);
    },
  });

  await h.session.start();
  await h.session.selectTab("routing");
  // Initially on Claude: installed, no upgrade needed.
  assert.equal(h.session.getSnapshot().activeHarness.id, "claude");
  assert.equal(h.session.getSnapshot().shellHook.state, "installed");
  assert.equal(h.session.getSnapshot().shellHook.needsUpgrade, false);
  assert.equal(h.session.getSnapshot().shellHook.canUpgrade, false);

  // Switching to Antigravity on Routing tab loads Antigravity's hook state and detects legacy upgrade.
  await h.session.selectHarness("antigravity");
  const agySnap = h.session.getSnapshot();
  assert.equal(agySnap.activeHarness.id, "antigravity");
  assert.equal(agySnap.showHarnessFilter, true);
  assert.equal(agySnap.routing.healthKind, "warning");
  assert.equal(agySnap.routing.warningCode, "shell_hook_upgrade_needed");
  assert.equal(agySnap.shellHook.state, "installed");
  assert.equal(agySnap.shellHook.needsUpgrade, true);
  assert.equal(agySnap.shellHook.canUpgrade, true);
  assert.equal(agySnap.shellHook.inactiveReason, null);

  // Upgrading in place calls routing hook install --harness antigravity and clears upgrade warning.
  assert.equal(await h.session.upgradeShellHook(), true);
  const afterSnap = h.session.getSnapshot();
  assert.equal(afterSnap.shellHook.needsUpgrade, false);
  assert.equal(afterSnap.shellHook.canUpgrade, false);
  assert.equal(afterSnap.routing.mode, "shell-init");
  assert.equal(afterSnap.routing.healthKind, "healthy");
  assert.match(en(afterSnap.shellHook.message.text), /Upgraded in \/Users\/dev\/\.zshrc/);
});
