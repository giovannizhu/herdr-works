// Magpie Link cards and unified Magpie section model: contract parsing of the
// recorded status fixture and end-to-end Panel Session snapshot through the
// shared harness.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseStatusOutcome } from "../mods/account-manager/core/contract.js";
import { projectMagpieLinkCard } from "../mods/account-manager/core/magpie-link.js";
import { createPanelSessionHarness, okJson, ran } from "./helpers/panel-session-harness.js";

function createLinkHarness() {
  return createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-magpie-links");
      if (args[0] === "quota") return ran("quota-single-ok");
      if (args[0] === "use") {
        return okJson({
          schemaVersion: 1,
          harness: "claude",
          activeAccount: args[3],
          pointerPath: "/home/dev/.claude-profiles/selected",
          created: false,
        });
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
}

test("status parsing keeps a Link's Preset, tier mapping, efforts, and preferences", () => {
  const parsed = parseStatusOutcome(ran("status-magpie-links"));
  assert.equal(parsed.ok, true);
  const byId = new Map(parsed.status.harnesses.claude.accounts.map((a) => [a.id, a]));
  const alpha = byId.get("magpie-alpha");
  assert.equal(alpha.kind, "magpie-link");
  assert.deepEqual(alpha.magpie, {
    preset: "alpha",
    mapping: {
      main: "acme/model-a",
      opus: "acme/model-a",
      sonnet: "other/model-x[1m]",
      haiku: "acme/model-c",
      fable: "",
      subagent: "acme/model-b",
    },
    effort: "high",
    tierEfforts: { opus: "max", sonnet: "low" },
    hidden: false,
    overrides: { sonnet: "other/model-x[1m]" },
  });
  assert.equal(byId.get("magpie-beta").magpie.hidden, true);
  assert.equal(byId.get("work").magpie, null, "other kinds carry no Link data");
});

test("projectMagpieLinkCard includes gateway reachability, disabled launch state, quota, and metaText internally", () => {
  const account = {
    id: "magpie-alpha",
    kind: "magpie-link",
    capabilities: { canSetDefault: true, canLaunchTab: false },
    liveSessions: [{ pid: 42 }],
    magpie: {
      preset: "alpha",
      mapping: { main: "acme/model-a" },
      effort: "high",
      tierEfforts: {},
      hidden: false,
      overrides: {},
    },
  };
  const card = projectMagpieLinkCard(account, {
    activeAccount: "default",
    magpie: { state: "available", gateway: "unreachable", launchSettings: "ok" },
    quotaEntry: { status: "ok", provider: { id: "acme", name: "Acme" }, balance: { display: "$4.00" }, windows: [] },
  });
  assert.deepEqual(card.gateway, { state: "unreachable", label: "Gateway not running", tone: "warning" });
  assert.equal(card.actions.newTab.visible, true);
  assert.equal(card.actions.newTab.disabled, true);
  assert.equal(card.metaText, "effort high · 1 live");
  assert.equal(card.quota.balance, "$4.00");
});

test("Panel Session exposes one unified snap.magpie section with visible/hidden Links, gateway state, and actions", async () => {
  const h = createLinkHarness();
  const { session } = h;
  await session.start();
  const snap = session.getSnapshot();

  assert.equal("links" in snap, false, "split snap.links key is replaced by unified snap.magpie");
  assert.equal(snap.magpie.visible, true);
  assert.equal(snap.magpie.state, "available");
  assert.deepEqual(snap.magpie.gateway, { state: "unreachable", label: "Gateway not running", tone: "warning" });
  assert.deepEqual(snap.magpie.visibleLinks.map((c) => c.id), ["magpie-alpha"]);
  assert.deepEqual(snap.magpie.hiddenLinks.map((c) => c.id), ["magpie-beta"]);
  assert.equal(snap.magpie.hiddenCount, 1);
  assert.equal(snap.magpie.hiddenExpanded, false);
  assert.equal(snap.magpie.editor, null);

  const links = snap.cards.filter((c) => c.kind === "magpie-link");
  assert.deepEqual(links.map((c) => c.id), ["magpie-alpha", "magpie-beta"]);
  const others = snap.cards.filter((c) => c.kind !== "magpie-link").map((c) => c.id);
  assert.deepEqual(others, ["default", "work"], "subscription cards keep their order ahead of Links");

  const [alpha] = snap.magpie.visibleLinks;
  const [beta] = snap.magpie.hiddenLinks;
  assert.equal(alpha.title, "alpha");
  assert.equal(alpha.isActive, true);
  assert.equal(alpha.metaText, "effort high");
  // The overridden tier is marked; each tier shows the effort its Preset sets.
  assert.deepEqual(alpha.mapping, [
    { key: "main", tier: "Main", model: "acme/model-a", overridden: false, effort: "" },
    { key: "opus", tier: "Opus", model: "acme/model-a", overridden: false, effort: "max" },
    { key: "sonnet", tier: "Sonnet", model: "other/model-x[1m]", overridden: true, effort: "low" },
    { key: "haiku", tier: "Haiku", model: "acme/model-c", overridden: false, effort: "" },
    { key: "subagent", tier: "Subagent", model: "acme/model-b", overridden: false, effort: "" },
  ]);
  assert.equal(alpha.effort, "high");
  assert.equal(alpha.actions.setDefault.visible, false, "the active Link is already the Active Pointer");
  assert.equal(alpha.actions.newTab.visible, true);
  assert.equal(alpha.actions.newTab.disabled, true);
  assert.equal(alpha.actions.signIn.visible, false);
  assert.equal(alpha.actions.remove.visible, false);

  // Tiers left at the agent default are not listed.
  assert.deepEqual(beta.mapping, [{ key: "main", tier: "Main", model: "other/model-x[1m]", overridden: false, effort: "" }]);
  assert.equal(beta.actions.setDefault.visible, true);

  // New Tab launches the Link by id; Set Default points at it.
  session.launchNewTab("magpie-beta");
  assert.deepEqual(h.runCalls.at(-1).args.argv.slice(-3), ["--harness", "claude", "magpie-beta"]);
  await session.useAccount("magpie-beta");
  assert.deepEqual(
    h.execCalls.find((c) => c.args[0] === "use")?.args,
    ["use", "--harness", "claude", "magpie-beta", "--json"],
  );
  session.close();
});
