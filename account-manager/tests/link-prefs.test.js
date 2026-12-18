// Magpie Link preferences: hidden Links fold behind a collapsed row, the
// override editor picks gateway models from `link models`, and Open in Magpie
// opens Magpie's own interface. All through the unified Panel Session seam.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createPanelSessionHarness, okJson, ran } from "./helpers/panel-session-harness.js";

// A listing-sourced `link models --json` result, in the shape herdr-accounts prints.
const LISTING = {
  models: [
    { model: "acme/model-a", name: "Model A", group: "Acme", efforts: ["low", "high"] },
    { model: "acme/model-b", name: "", group: "Acme", efforts: [] },
    { model: "other/model-x[1m]", name: "Model X", group: "Other", efforts: [] },
  ],
  source: "listing",
};

async function started({ spaces, models = () => okJson(LISTING), link = null } = {}) {
  const h = createPanelSessionHarness({
    spaces: spaces ?? [{ id: "s1", name: "app", folder: "/home/dev/app", machine: null, active: true }],
    focused: { space: "s1", cwd: "/home/dev/app/src" },
    exec: async (_cmd, args) => {
      if (args[0] === "status") return ran("status-magpie-links");
      if (args[0] === "quota") return ran("quota-single-ok");
      if (args[0] === "link" && args[1] === "models") return models();
      if (args[0] === "link") return link ? link(args) : ran("link-override-sonnet");
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  await h.session.start();
  return h;
}

const linkCalls = (h) => h.execCalls.filter((c) => c.args[0] === "link").map((c) => c.args);

test("a hidden Link sits behind a collapsed row in snap.magpie that expands on demand", async () => {
  const { session } = await started();
  let snap = session.getSnapshot();

  assert.deepEqual(snap.magpie.visibleLinks.map((c) => c.id), ["magpie-alpha"]);
  assert.deepEqual(snap.magpie.hiddenLinks.map((c) => c.id), ["magpie-beta"]);
  const beta = snap.magpie.hiddenLinks[0];
  assert.equal(beta.hidden, true);
  assert.equal(beta.actions.unhide.visible, true);
  assert.equal(beta.actions.hide.visible, false);
  assert.equal(snap.magpie.visibleLinks[0].hidden, false);
  assert.equal(snap.magpie.hiddenCount, 1);
  assert.equal(snap.magpie.hiddenExpanded, false, "hidden Links start folded away");

  session.toggleHiddenLinks();
  snap = session.getSnapshot();
  assert.equal(snap.magpie.hiddenExpanded, true);
  session.toggleHiddenLinks();
  assert.equal(session.getSnapshot().magpie.hiddenExpanded, false);
  session.close();
});

test("hiding, unhiding, overriding, and clearing go through the link verbs and refresh status", async () => {
  const h = await started();
  const { session } = h;
  const statusReads = () => h.execCalls.filter((c) => c.args[0] === "status").length;
  const before = statusReads();

  await session.hideLink("magpie-alpha");
  await session.unhideLink("magpie-beta");
  await session.setLinkOverride("magpie-alpha", "haiku", "acme/model-b");
  await session.clearLinkOverride("magpie-alpha", "sonnet");
  await session.clearLinkOverride("magpie-alpha", null);

  assert.deepEqual(linkCalls(h), [
    ["link", "hide", "--harness", "claude", "magpie-alpha", "--json"],
    ["link", "unhide", "--harness", "claude", "magpie-beta", "--json"],
    ["link", "override", "--harness", "claude", "magpie-alpha", "--tier", "haiku", "--model", "acme/model-b", "--json"],
    ["link", "clear", "--harness", "claude", "magpie-alpha", "--tier", "sonnet", "--json"],
    ["link", "clear", "--harness", "claude", "magpie-alpha", "--all", "--json"],
  ]);
  assert.equal(statusReads() - before, 5, "each change re-reads status");
  session.close();
});

test("a refused link verb surfaces herdr-accounts' message", async () => {
  const { session } = await started({
    link: () =>
      okJson(
        {
          schemaVersion: 1,
          error: { code: "link_not_found", message: '"magpie-gone" is not a Magpie Link on this Machine', exitCode: 2 },
        },
        2,
      ),
  });
  const res = await session.hideLink("magpie-gone");
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "link_not_found");
  assert.deepEqual(session.getSnapshot().notice, {
    level: "error",
    text: '"magpie-gone" is not a Magpie Link on this Machine',
  });
  session.close();
});

test("the override editor lists every tier and offers gateway models grouped as Magpie lists them", async () => {
  const h = await started();
  const { session } = h;
  assert.equal(session.getSnapshot().magpie.editor, null);

  await session.openLinkEditor("magpie-alpha");
  const editor = session.getSnapshot().magpie.editor;
  assert.equal(editor.accountId, "magpie-alpha");
  assert.equal(editor.title, "alpha");
  assert.equal(editor.tier, "main", "the editor starts on the main tier");
  assert.deepEqual(
    editor.tiers.map((t) => [t.key, t.model, t.overridden]),
    [
      ["main", "acme/model-a", false],
      ["opus", "acme/model-a", false],
      ["sonnet", "other/model-x[1m]", true],
      ["haiku", "acme/model-c", false],
      ["fable", "", false],
      ["subagent", "acme/model-b", false],
    ],
    "tiers left at the agent default are offered too",
  );
  assert.equal(editor.overrideCount, 1);

  assert.deepEqual(linkCalls(h), [["link", "models", "--harness", "claude", "--json"]]);
  assert.equal(editor.models.state, "ready");
  assert.equal(editor.models.fallback, false);
  assert.deepEqual(
    editor.models.groups.map((g) => [g.name, g.models.map((m) => [m.model, m.label, m.current])]),
    [
      ["Acme", [["acme/model-a", "Model A", true], ["acme/model-b", "acme/model-b", false]]],
      ["Other", [["other/model-x[1m]", "Model X", false]]],
    ],
    "the main tier's current model is marked",
  );

  session.selectLinkEditorTier("sonnet");
  const onSonnet = session.getSnapshot().magpie.editor;
  assert.equal(onSonnet.tier, "sonnet");
  assert.equal(onSonnet.current.overridden, true);
  assert.deepEqual(
    onSonnet.models.groups.flatMap((g) => g.models).filter((m) => m.current).map((m) => m.model),
    ["other/model-x[1m]"],
  );

  // Picking a model overrides the selected tier; the editor stays open.
  session.selectLinkEditorTier("fable");
  await session.pickLinkEditorModel("acme/model-b");
  assert.deepEqual(linkCalls(h).at(-1), [
    "link", "override", "--harness", "claude", "magpie-alpha", "--tier", "fable", "--model", "acme/model-b", "--json",
  ]);
  await session.resetLinkEditorTier();
  assert.deepEqual(linkCalls(h).at(-1), ["link", "clear", "--harness", "claude", "magpie-alpha", "--tier", "fable", "--json"]);
  assert.equal(session.getSnapshot().magpie.editor.accountId, "magpie-alpha");

  session.closeLinkEditor();
  assert.equal(session.getSnapshot().magpie.editor, null);

  // The model list is read once per Machine.
  await session.openLinkEditor("magpie-beta");
  assert.equal(linkCalls(h).filter((a) => a[1] === "models").length, 1);
  session.close();
});

test("the picker says when it fell back to the capability table, and when no list is available", async () => {
  let { session } = await started({ models: () => ran("link-models-capabilities") });
  await session.openLinkEditor("magpie-beta");
  let models = session.getSnapshot().magpie.editor.models;
  assert.equal(models.state, "ready");
  assert.equal(models.fallback, true);
  assert.deepEqual(models.groups, [
    { name: "", models: [{ model: "acme/model-a", label: "acme/model-a", efforts: [], current: false }] },
  ]);
  session.close();

  ({ session } = await started({ models: () => okJson({ models: [], source: "none" }) }));
  await session.openLinkEditor("magpie-beta");
  models = session.getSnapshot().magpie.editor.models;
  assert.equal(models.state, "empty");
  session.close();

  ({ session } = await started({ models: () => ({ code: 1, stdout: "", stderr: "boom" }) }));
  await session.openLinkEditor("magpie-beta");
  models = session.getSnapshot().magpie.editor.models;
  assert.equal(models.state, "error");
  assert.equal(models.message, "boom");
  session.close();
});

test("Open in Magpie opens Magpie's own interface in a Herdr terminal on the selected Machine", async () => {
  let h = await started();
  h.session.openInMagpie();
  assert.deepEqual(h.runCalls.at(-1), {
    name: "tab.new",
    args: { space: "s1", folder: "/home/dev/app/src", argv: ["magpie", "tui"], focus: true, name: "Magpie" },
  });
  assert.equal(linkCalls(h).length, 0, "nothing is changed through herdr-accounts");
  h.session.close();

  h = await started({ spaces: [] });
  h.session.openInMagpie();
  assert.deepEqual(h.runCalls.at(-1), {
    name: "space.new",
    args: { folder: "", machine: "", argv: ["magpie", "tui"], focus: true, name: "Magpie" },
  });
  h.session.close();
});
