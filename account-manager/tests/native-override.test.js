// Native Settings Override, through the shared Panel Session seam: the
// Default card and Routing Health turn amber while the native settings.json
// carries routing keys, "Restore native settings" runs the engine's
// `native restore` on the selected Machine and re-reads status (handling full
// restore, partial restore, and failure), and without Magpie the card offers
// the file and keys to copy.

import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPECTED_CLI_VERSION } from "../mods/account-manager/core/contract.js";
import { createTranslator, localizeMessage } from "../mods/account-manager/core/i18n.js";
import { createPanelSessionHarness, fixtureJson, okJson, ran } from "./helpers/panel-session-harness.js";

const OVERRIDE = {
  settingsFile: "/Users/dev/.claude/settings.json",
  keys: ["env.ANTHROPIC_AUTH_TOKEN", "env.ANTHROPIC_BASE_URL", "model"],
  restore: "magpie",
};

function statusOutcome(nativeOverride) {
  const doc = fixtureJson("status-single-default");
  doc.cliVersion = EXPECTED_CLI_VERSION;
  if (nativeOverride) doc.harnesses.claude.accounts[0].nativeOverride = nativeOverride;
  return okJson(doc);
}

function createNativeHarness({ override = OVERRIDE, restoreMode = "ok", machines = [{ name: null, layout: "ready" }] } = {}) {
  let current = override;
  return createPanelSessionHarness({
    machines,
    exec: async (cmd, args) => {
      if (args[0] === "status") return statusOutcome(current);
      if (args[0] === "quota") return ran("quota-single-ok");
      if (args[0] === "routing" && args[1] === "hook") return ran("hook-status-absent");
      if (args[0] === "native" && args[1] === "restore") {
        if (restoreMode === "fail") {
          return {
            code: 1,
            stdout: JSON.stringify({
              schemaVersion: 1,
              error: { code: "native_restore_failed", message: "`magpie claude default` did not finish", exitCode: 1 },
            }),
            stderr: "",
          };
        }
        if (restoreMode === "partial") {
          current = {
            settingsFile: "/Users/dev/.claude/settings.json",
            keys: ["env.ANTHROPIC_BASE_URL"],
            restore: "",
          };
          return okJson({ schemaVersion: 1, harness: "claude", restoredBy: "magpie", nativeOverride: current });
        }
        current = null;
        return okJson({ schemaVersion: 1, harness: "claude", restoredBy: "magpie", nativeOverride: null });
      }
      throw new Error(`unexpected exec: ${cmd} ${args.join(" ")}`);
    },
  });
}

const defaultCard = (session, tr) => session.getSnapshot(tr).cards.find((card) => card.isDefault);

test("the Default card and Routing Health warn while native settings override the subscription", async () => {
  const { session } = createNativeHarness();
  await session.start();
  const card = defaultCard(session);
  assert.ok(card.nativeOverride, "Default card carries the warning");
  assert.equal(card.nativeOverride.file, "/Users/dev/.claude/settings.json");
  assert.deepEqual(card.nativeOverride.keys, ["env.ANTHROPIC_AUTH_TOKEN", "env.ANTHROPIC_BASE_URL", "model"]);
  assert.match(card.nativeOverride.text, /new sessions on Default use these settings instead of its subscription/i);
  assert.equal(card.nativeOverride.canRestore, true);

  const routing = session.getSnapshot().routing;
  assert.equal(routing.healthKind, "warning");
  assert.equal(routing.title, "Default Account overridden");
  assert.match(routing.nativeOverride, /settings\.json/);
  session.close();
});

test("no warning when the native settings keep the subscription", async () => {
  const { session } = createNativeHarness({ override: null });
  await session.start();
  assert.equal(defaultCard(session).nativeOverride, null);
  const routing = session.getSnapshot().routing;
  assert.notEqual(routing.healthKind, "warning");
  assert.equal(routing.nativeOverride, null);
  session.close();
});

test("Restore native settings runs on the selected Machine and the warning clears", async () => {
  const machines = [
    { name: null, layout: "ready" },
    { name: "build-box", layout: "ready" },
  ];
  const { session, execCalls } = createNativeHarness({ machines });
  await session.start();
  await session.selectMachine("build-box");
  assert.ok(defaultCard(session).nativeOverride);

  const res = await session.restoreNativeSettings();
  assert.equal(res.ok, true);
  const call = execCalls.find((x) => x.args[0] === "native");
  assert.deepEqual(call.args, ["native", "restore", "--harness", "claude", "--json"]);
  assert.equal(call.opts.on, "build-box");
  const after = execCalls.indexOf(call);
  assert.ok(execCalls.slice(after + 1).some((x) => x.args[0] === "status" && x.opts.on === "build-box"), "status re-read");
  assert.equal(defaultCard(session).nativeOverride, null);
  assert.equal(session.getSnapshot().notice.level, "success");
  assert.equal(
    localizeMessage("en", session.getSnapshot().notice.text),
    "Restored the native settings. New Default sessions use its subscription.",
  );
  session.close();
});

test("a partial restore emits a warning notice, keeps remaining override keys, and localizes cleanly", async () => {
  const { session } = createNativeHarness({ restoreMode: "partial" });
  await session.start();

  const res = await session.restoreNativeSettings();
  assert.equal(res.ok, true);
  const snap = session.getSnapshot();
  assert.equal(snap.notice.level, "warning");
  assert.equal(
    localizeMessage("en", snap.notice.text),
    "Magpie restored its settings, but other routing keys remain in the native settings.",
  );
  assert.notEqual(localizeMessage("fr", snap.notice.text), localizeMessage("en", snap.notice.text));
  const frCard = defaultCard(session, createTranslator("fr"));
  assert.deepEqual(frCard.nativeOverride.keys, ["env.ANTHROPIC_BASE_URL"]);
  assert.equal(frCard.nativeOverride.canRestore, false);
  session.close();
});

test("a failed restore keeps the warning and says so", async () => {
  const { session } = createNativeHarness({ restoreMode: "fail" });
  await session.start();
  const res = await session.restoreNativeSettings();
  assert.equal(res.ok, false);
  assert.ok(defaultCard(session).nativeOverride);
  assert.equal(session.getSnapshot().notice.level, "error");
  session.close();
});

test("without Magpie the card offers the file and keys to copy instead of Restore", async () => {
  const { session } = createNativeHarness({ override: { ...OVERRIDE, restore: "" } });
  await session.start();
  const ov = defaultCard(session).nativeOverride;
  assert.equal(ov.canRestore, false);
  assert.equal(
    ov.guidance,
    "Remove these keys from /Users/dev/.claude/settings.json:\nenv.ANTHROPIC_AUTH_TOKEN\nenv.ANTHROPIC_BASE_URL\nmodel",
  );
  session.close();
});
