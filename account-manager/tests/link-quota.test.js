// Link provider readings: the recorded `quota --all --json` fixture with Magpie
// Links flows through the Panel Session seam into Link cards and the shared bridge.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuotaOutcome } from "../mods/account-manager/core/contract.js";
import { SHARED_STATE_KEY } from "../mods/account-manager/core/shared-bridge.js";
import { createPanelSessionHarness, fixture, fixtureJson, okJson, ran } from "./helpers/panel-session-harness.js";

const NOW = 1_733_800_000_000;

// Rewrites one Link's reading in the recorded quota fixture.
function quotaWith(id, patch) {
  const doc = fixtureJson("quota-magpie-links");
  doc.harnesses.claude.accounts = doc.harnesses.claude.accounts.map((a) => (a.id === id ? { ...a, ...patch } : a));
  return okJson(doc);
}

function createQuotaHarness(quotaOutcome = ran("quota-magpie-links")) {
  return createPanelSessionHarness({
    now: NOW,
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-magpie-links");
      if (args[0] === "quota") return quotaOutcome;
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
}

async function linkCards(quotaOutcome) {
  const h = createQuotaHarness(quotaOutcome);
  await h.session.start();
  const snap = h.session.getSnapshot();
  const map = new Map([...snap.magpie.visibleLinks, ...snap.magpie.hiddenLinks].map((c) => [c.id, c]));
  h.session.close();
  return { h, map };
}

test("quota parsing keeps each reading's source, provider, and balance", () => {
  const parsed = parseQuotaOutcome(ran("quota-magpie-links"));
  assert.equal(parsed.ok, true);
  const byId = new Map(parsed.quota.harnesses.claude.accounts.map((a) => [a.id, a]));
  assert.equal(byId.get("default").source, "anthropic-oauth");
  assert.equal(byId.get("default").provider, null);
  assert.equal(byId.get("default").balance, null);
  const alpha = byId.get("magpie-alpha");
  assert.equal(alpha.source, "magpie");
  assert.deepEqual(alpha.provider, { id: "acme", name: "Acme Gateway", kind: "balance" });
  assert.deepEqual(alpha.balance, { display: "$12.50", amount: 12.5, currency: "USD" });
});

test("a reading without a source is read as an Anthropic subscription reading", () => {
  const parsed = parseQuotaOutcome({
    code: 0,
    stdout: fixture("quota-single-ok").replaceAll('"source": "anthropic-oauth",', ""),
    stderr: "",
  });
  assert.equal(parsed.quota.harnesses.claude.accounts[0].source, "anthropic-oauth");
});

test("Link cards show the balance or windows of their main model's provider", async () => {
  const { map: cards } = await linkCards();

  const alpha = cards.get("magpie-alpha").quota;
  assert.equal(alpha.provider, "Acme Gateway");
  assert.equal(alpha.balance, "$12.50");
  assert.deepEqual(alpha.windows, []);
  assert.equal(alpha.note, null);

  const beta = cards.get("magpie-beta").quota;
  assert.equal(beta.provider, "Other Plan");
  assert.equal(beta.balance, "");
  assert.deepEqual(
    beta.windows.map((w) => [w.label, w.usedPct, w.critical]),
    [
      ["5h", 92, true],
      ["7d", 30, false],
    ],
  );
});

test("a provider without balance data reads 'not available' without an error", async () => {
  const { map: cards } = await linkCards(
    quotaWith("magpie-alpha", { status: "unsupported", provider: { id: "acme", name: "", kind: "" }, balance: undefined }),
  );
  const q = cards.get("magpie-alpha").quota;
  assert.equal(q.provider, "acme");
  assert.equal(q.balance, "");
  assert.equal(q.note, "Balance not available");
  assert.equal(q.isError, false);
});

test("a failing balance check says so on the Link card", async () => {
  const { map: timedOut } = await linkCards(
    quotaWith("magpie-alpha", { status: "error", errorCode: "timeout", provider: undefined, balance: undefined }),
  );
  assert.equal(timedOut.get("magpie-alpha").quota.note, "Balance check timed out");
  assert.equal(timedOut.get("magpie-alpha").quota.isError, true);

  const { map: failed } = await linkCards(
    quotaWith("magpie-alpha", { status: "unavailable", errorCode: "provider_error", balance: undefined }),
  );
  assert.equal(failed.get("magpie-alpha").quota.note, "Balance unavailable");
});

test("shared state carries the source, provider, and balance, and nothing personal", async () => {
  const { h } = await linkCards();
  const state = h.host.shared(SHARED_STATE_KEY);
  const accounts = new Map(state.byMachine.local.harnesses.claude.accounts.map((a) => [a.id, a]));
  assert.equal(accounts.get("default").quota.source, "anthropic-oauth");
  const alpha = accounts.get("magpie-alpha").quota;
  assert.equal(alpha.source, "magpie");
  assert.deepEqual(alpha.provider, { id: "acme", name: "Acme Gateway", kind: "balance" });
  assert.deepEqual(alpha.balance, { display: "$12.50", amount: 12.5, currency: "USD" });
  assert.equal(accounts.get("magpie-beta").quota.windows[0].usedPct, 92);
  assert.doesNotMatch(JSON.stringify(state), /example\.invalid|"user"/);
});
