// One-click Install / Update of herdr-accounts through the Panel Session seam:
// the snapshot's `install` block and the `installCli` action, with the
// installer itself injected through `host.installCli`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPECTED_CLI_VERSION, INSTALL_COMMAND, REMOTE_INSTALL_COMMAND } from "../mods/account-manager/core/contract.js";
import { localizeMessage } from "../mods/account-manager/core/i18n.js";
import { createPanelSessionHarness, fixture, fixtureJson, okJson } from "./helpers/panel-session-harness.js";

const en = (value) => localizeMessage("en", value);

function statusWithVersion(version) {
  const doc = fixtureJson("status-single-default");
  doc.cliVersion = version;
  return doc;
}

function createInstallHarness({
  machines = [{ name: null, layout: "ready" }],
  installed = () => false,
  version = EXPECTED_CLI_VERSION,
  installCli,
} = {}) {
  return createPanelSessionHarness({
    machines,
    spaces: [{ id: "s1", name: "app", folder: "/Users/dev/app", machine: null, active: true }],
    focused: { space: "s1", cwd: "/Users/dev/app" },
    exec: async (cmd, args) => {
      if (!installed()) throw new Error("cannot run program: ENOENT");
      if (args[0] === "status") return okJson(statusWithVersion(typeof version === "function" ? version() : version));
      if (args[0] === "quota") return { code: 0, stdout: fixture("quota-single-ok"), stderr: "" };
      throw new Error(`unexpected exec: ${cmd} ${args.join(" ")}`);
    },
    installCli: installCli ?? (async () => ({ ok: false, error: "not scripted", manualCommand: "" })),
  });
}

test("a missing executable offers Install and a manual command that works from anywhere", async () => {
  const { session } = createInstallHarness();
  await session.start();
  const s = session.getSnapshot();
  assert.equal(s.cliState, "missing");
  assert.equal(s.install.kind, "missing");
  assert.equal(s.install.canInstall, true);
  assert.equal(s.install.manualCommand, INSTALL_COMMAND);
  assert.match(INSTALL_COMMAND, /^curl -fsSL https:\/\/raw\.githubusercontent\.com\/[^ ]+\/account-manager\/install\.sh \| sh$/);
  assert.doesNotMatch(INSTALL_COMMAND, /^\.\//);
});

test("a remote Machine's manual command installs only the executable", async () => {
  const { session } = createInstallHarness({ machines: [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }] });
  await session.selectMachine("vps");
  const s = session.getSnapshot();
  assert.equal(s.cliState, "missing");
  assert.equal(s.install.manualCommand, REMOTE_INSTALL_COMMAND);
  assert.match(REMOTE_INSTALL_COMMAND, /\| sh -s -- --cli-only$/);
});

test("Install reports progress, then re-probes and shows the panel", async () => {
  let isInstalled = false;
  const steps = [];
  let h;
  h = createInstallHarness({
    installed: () => isInstalled,
    installCli: async ({ onStep }) => {
      onStep("Building herdr-accounts for darwin/arm64");
      steps.push(h.session.getSnapshot().install.step);
      isInstalled = true;
      return { ok: true, executable: "/Users/dev/.local/bin/herdr-accounts", reported: "0.1.0" };
    },
  });
  await h.session.start();
  assert.equal(h.session.getSnapshot().cliState, "missing");

  const done = await h.session.installCli();
  assert.equal(done, true);
  assert.deepEqual(steps, ["Building herdr-accounts for darwin/arm64"]);
  assert.equal(h.installCalls.length, 1);
  assert.equal(h.installCalls[0].machine, null);
  assert.equal(h.installCalls[0].targetVersion, EXPECTED_CLI_VERSION);
  const s = h.session.getSnapshot();
  assert.equal(s.cliState, "ok");
  assert.equal(s.install.kind, null);
  assert.equal(s.install.busy, false);
  assert.equal(s.notice.level, "success");
  assert.match(en(s.notice.text), /^Installed herdr-accounts/);
});

test("a failed Install keeps the card with the reason and a manual command", async () => {
  const { session } = createInstallHarness({
    installCli: async () => ({
      ok: false,
      error: "No herdr-accounts release is published yet.",
      manualCommand: "sh '/src/account-manager/install.sh' --from-source --cli-only",
    }),
  });
  await session.start();
  assert.equal(await session.installCli(), false);
  const s = session.getSnapshot();
  assert.equal(s.cliState, "missing");
  assert.equal(s.install.busy, false);
  assert.equal(s.install.canInstall, true);
  assert.equal(s.install.error, "No herdr-accounts release is published yet.");
  assert.equal(s.install.manualCommand, "sh '/src/account-manager/install.sh' --from-source --cli-only");
});

test("an older release build offers Update on that Machine only; a dev build never does", async () => {
  let version = "0.0.9";
  const { session } = createInstallHarness({ installed: () => true, version: () => version });
  await session.start();
  let s = session.getSnapshot();
  assert.equal(s.install.kind, "outdated");
  assert.equal(s.install.canUpdate, true);
  assert.equal(s.install.installedVersion, "0.0.9");

  version = "dev";
  await session.refreshStatus();
  s = session.getSnapshot();
  assert.equal(s.install.kind, null);
  assert.equal(s.install.canUpdate, false);
});

test("Update on a remote Machine passes the Machine to the installer", async () => {
  let version = "0.0.9";
  const h = createInstallHarness({
    machines: [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }],
    installed: () => true,
    version: () => version,
    installCli: async () => {
      version = EXPECTED_CLI_VERSION;
      return { ok: true, executable: "~/.local/bin/herdr-accounts" };
    },
  });
  await h.session.selectMachine("vps");
  assert.equal(h.session.getSnapshot().install.kind, "outdated");
  assert.equal(await h.session.installCli(), true);
  assert.equal(h.installCalls[0].machine, "vps");
  const s = h.session.getSnapshot();
  assert.equal(s.install.kind, null);
  assert.match(en(s.notice.text), /^Updated herdr-accounts/);
});
