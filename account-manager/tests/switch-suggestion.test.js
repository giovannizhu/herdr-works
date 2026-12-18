// The switch suggestion is named by the engine (harnesses.claude.suggestion in
// status and quota); the mod only renders it, lets the user accept it with an
// explicit `use`, and remembers a dismissal until the window resets.
// Driven through the unified Panel Session seam.

import { test } from "node:test";
import assert from "node:assert/strict";
import { dismissalsPath, settingsDir } from "../mods/account-manager/core/persistence.js";
import { createPanelSessionHarness, fixtureJson, okJson } from "./helpers/panel-session-harness.js";

const T0 = 1_733_800_000_000;
const RESET = 1_893_474_000_000;
const APP_HOME = "/Users/dev/.config/herdr-app";

const SUGGESTION = {
  fromAccount: "default",
  toAccount: "acc2",
  toUsedPct: 12,
  window: { id: "5h", label: "5h", usedPct: 91, resetsAt: RESET },
};

const OMIT = Symbol("omit");

function statusDoc({ suggestion = null, active = "default", withLink = false } = {}) {
  const doc = fixtureJson("status-multi-healthy");
  const h = doc.harnesses.claude;
  h.activeAccount = active;
  h.accounts.find((a) => a.id === "acc2").label = "Work Pro";
  if (withLink) {
    h.accounts.push({
      ...h.accounts[1],
      id: "magpie-beta",
      kind: "magpie-link",
      label: "beta",
      loggedIn: false,
      capabilities: { ...h.accounts[1].capabilities, canSignIn: false },
      magpie: { preset: "beta", mapping: { main: "other/model-x" }, effort: "" },
    });
  }
  if (suggestion === OMIT) delete h.suggestion;
  else h.suggestion = suggestion;
  return doc;
}

function quotaDoc({ suggestion = SUGGESTION, ids = null } = {}) {
  const doc = fixtureJson("quota-healthy-critical");
  const h = doc.harnesses.claude;
  if (ids) h.accounts = h.accounts.filter((a) => ids.includes(a.id));
  if (suggestion === OMIT) delete h.suggestion;
  else h.suggestion = suggestion;
  return doc;
}

const engine = (over = {}) => (_cmd, args) => {
  if (args[0] === "status") return okJson(over.status ?? statusDoc({ suggestion: null }));
  if (args[0] === "quota") return okJson(over.quota ?? quotaDoc());
  if (args[0] === "use") return okJson(fixtureJson("use-acc2"));
  throw new Error(`unexpected: ${args.join(" ")}`);
};

function createSuggestionHarness({ exec = engine(), files = new Map(), now = T0 } = {}) {
  return createPanelSessionHarness({
    appHome: APP_HOME,
    now,
    files,
    exec,
  });
}

test("the panel shows the suggestion the engine names, with labels, and computes none itself", async () => {
  const h = createSuggestionHarness();
  await h.session.start();

  assert.deepEqual(h.session.getSnapshot().suggestion, {
    fromId: "default",
    fromLabel: "Default",
    toId: "acc2",
    toLabel: "Work Pro",
    windowLabel: "5h",
    usedPct: 91,
    toUsedPct: 12,
    resetsAt: RESET,
    resetsNow: false,
    resetText: "1848d 1h",
  });

  // The same readings (default at 91%) without an engine suggestion show nothing.
  const h2 = createSuggestionHarness({ exec: engine({ quota: quotaDoc({ suggestion: null }) }) });
  await h2.session.start();
  assert.equal(h2.session.getSnapshot().suggestion, null);

  // An older engine without the field shows nothing either.
  const h3 = createSuggestionHarness({
    exec: engine({ quota: quotaDoc({ suggestion: OMIT }), status: statusDoc({ suggestion: OMIT }) }),
  });
  await h3.session.start();
  assert.equal(h3.session.getSnapshot().suggestion, null);
});

test("only accepting the suggestion changes the Active Pointer", async () => {
  let status = statusDoc({ suggestion: SUGGESTION });
  const h = createSuggestionHarness({
    exec: (cmd, args) => (args[0] === "status" ? okJson(status) : engine()(cmd, args)),
  });
  await h.session.start();
  h.advance(300_000);
  await h.session.tick();
  await h.session.refreshAll();
  assert.equal(h.execCalls.some((c) => c.args[0] === "use"), false, "nothing switches by itself");

  const s = h.session.getSnapshot().suggestion;
  status = statusDoc({ suggestion: null, active: "acc2" });
  await h.session.useAccount(s.toId);
  const use = h.execCalls.find((c) => c.args[0] === "use");
  assert.ok(use.args.includes("acc2"));
  assert.equal(h.session.getSnapshot().suggestion, null, "after the switch the engine reports no suggestion");
});

test("a suggestion about an Account that is no longer active is not shown", async () => {
  const h = createSuggestionHarness({ exec: engine({ status: statusDoc({ suggestion: null, active: "acc2" }) }) });
  await h.session.start();
  assert.equal(h.session.getSnapshot().suggestion, null);
});

test("a dismissed suggestion stays dismissed across a restart until its window resets", async () => {
  const files = new Map();
  const h = createSuggestionHarness({ files });
  await h.session.start();
  assert.ok(h.session.getSnapshot().suggestion);

  await h.session.dismissSuggestion();
  assert.equal(h.session.getSnapshot().suggestion, null);
  const saved = [...files.keys()].find((p) => p.startsWith(settingsDir(APP_HOME)) && p.includes("suggestion"));
  assert.ok(saved, "the dismissal is saved under the mod's data directory");

  // A restarted mod reads it back before showing anything.
  const h2 = createSuggestionHarness({ files });
  await h2.session.start();
  assert.equal(h2.session.getSnapshot().suggestion, null);

  // A different window crossing the threshold is a new suggestion.
  const weekly = { ...SUGGESTION, window: { id: "7d", label: "7d", usedPct: 95, resetsAt: RESET + 86_400_000 } };
  const h3 = createSuggestionHarness({ exec: engine({ quota: quotaDoc({ suggestion: weekly }) }), files });
  await h3.session.start();
  assert.equal(h3.session.getSnapshot().suggestion?.windowLabel, "7d");

  // Once the dismissed window resets, the suggestion may show again.
  const h4 = createSuggestionHarness({ files, now: RESET });
  await h4.session.start();
  assert.ok(h4.session.getSnapshot().suggestion);
});

test("a dismissal of a window without a reset time lasts until the engine stops naming it", async () => {
  const noReset = { ...SUGGESTION, window: { ...SUGGESTION.window, resetsAt: null } };
  let current = noReset;
  const files = new Map();
  const h = createSuggestionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") return okJson(statusDoc({ suggestion: current }));
      if (args[0] === "quota") return okJson(quotaDoc({ suggestion: current }));
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
    files,
  });
  await h.session.start();
  await h.session.dismissSuggestion();
  h.advance(86_400_000);
  await h.session.refreshAll();
  assert.equal(h.session.getSnapshot().suggestion, null, "still dismissed while the engine names the same window");

  current = null;
  await h.session.refreshAll();
  current = noReset;
  await h.session.refreshAll();
  assert.ok(h.session.getSnapshot().suggestion, "the window dropped below the threshold, so a new crossing shows again");
});

test("subscription readings arrive without waiting for Magpie", async () => {
  let releaseMagpie;
  const magpieGate = new Promise((r) => {
    releaseMagpie = r;
  });
  const h = createSuggestionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return okJson(statusDoc({ suggestion: null, withLink: true }));
      if (args[0] === "quota" && args.includes("magpie")) {
        await magpieGate;
        const doc = quotaDoc({ ids: [] });
        doc.harnesses.claude.accounts = [
          { id: "magpie-beta", source: "magpie", status: "ok", plan: "", windows: [{ id: "5h", label: "5h", usedPct: 40, resetsAt: null }], retryAfterMs: null, errorCode: null },
        ];
        doc.harnesses.claude.suggestion = { ...SUGGESTION, toAccount: "magpie-beta", toUsedPct: 40 };
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson(quotaDoc({ ids: ["default", "acc2", "work"] }));
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  await h.session.refreshStatus();
  const pending = h.session.refreshQuota({ force: true });
  for (let i = 0; i < 20; i++) await Promise.resolve();

  const quotaCalls = h.execCalls.filter((c) => c.args[0] === "quota").map((c) => c.args);
  assert.equal(quotaCalls.length, 2, "one call per source, in parallel");
  assert.ok(quotaCalls.some((a) => a.join(" ").includes("--source anthropic-oauth,none")));
  assert.ok(quotaCalls.some((a) => a.join(" ").includes("--source magpie")));
  const card = h.session.getSnapshot().cards.find((c) => c.id === "default");
  assert.equal(card.quota.status, "ok", "subscription readings are shown while Magpie is still running");

  releaseMagpie();
  await pending;
  assert.equal(h.session.getSnapshot().suggestion?.toId, "magpie-beta");
});

test("an engine without --source falls back to one quota call", async () => {
  const h = createSuggestionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") return okJson(statusDoc({ suggestion: null, withLink: true }));
      if (args[0] === "quota" && args.includes("--source")) {
        return okJson(
          { schemaVersion: 1, error: { code: "invalid_argument", message: 'unknown flag "--source"', exitCode: 2 } },
          2,
        );
      }
      if (args[0] === "quota") return okJson(quotaDoc());
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  await h.session.refreshStatus();
  await h.session.refreshQuota({ force: true });
  assert.ok(h.execCalls.some((c) => c.args[0] === "quota" && !c.args.includes("--source")));
  assert.equal(h.session.getSnapshot().cards.find((c) => c.id === "default").quota.status, "ok");
});

test("a dismissals file that cannot be parsed is never overwritten (review B1)", async () => {
  const corrupt = '{"version": 1, "dismissals": [';
  const files = new Map([[dismissalsPath(APP_HOME), corrupt]]);
  const h = createSuggestionHarness({ files });
  await h.session.start();
  assert.ok(h.session.getSnapshot().suggestion);

  await h.session.dismissSuggestion();
  assert.equal(h.session.getSnapshot().suggestion, null, "dismissed for this panel session");
  assert.equal(files.get(dismissalsPath(APP_HOME)), corrupt, "the unreadable file is kept as it was");
});

test("a dismissal survives reset times that jitter between readings (review D4)", async () => {
  const files = new Map();
  const h = createSuggestionHarness({ files });
  await h.session.start();
  await h.session.dismissSuggestion();

  // Upstream reports the same window's reset a few seconds apart.
  const jittered = { ...SUGGESTION, window: { ...SUGGESTION.window, resetsAt: RESET + 7_000 } };
  const h2 = createSuggestionHarness({ exec: engine({ quota: quotaDoc({ suggestion: jittered }) }), files });
  await h2.session.start();
  assert.equal(h2.session.getSnapshot().suggestion, null, "the same window with a jittered reset stays dismissed");

  // The next window of the same id resets hours later: a new crossing shows.
  const next = { ...SUGGESTION, window: { ...SUGGESTION.window, resetsAt: RESET + 5 * 3_600_000 } };
  const h3 = createSuggestionHarness({ exec: engine({ quota: quotaDoc({ suggestion: next }) }), files });
  await h3.session.start();
  assert.ok(h3.session.getSnapshot().suggestion, "the following window is a new suggestion");

  // The dismissal still expires at the reset it recorded.
  const h4 = createSuggestionHarness({ exec: engine({ quota: quotaDoc({ suggestion: jittered }) }), files, now: RESET + 1 });
  await h4.session.start();
  assert.ok(h4.session.getSnapshot().suggestion, "the dismissal ends once its window resets");
});
