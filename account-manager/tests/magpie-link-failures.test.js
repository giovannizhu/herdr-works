// Magpie Link failure states in the Accounts view: gateway state on Link
// cards, a Machine without Magpie, unreadable Magpie files, and orphaned Link
// directories (including 3.5s Remove? auto-disarm), through the shared Panel
// Session seam.

import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIRM_REMOVE_MS } from "../mods/account-manager/core/panel-session.js";
import { createPanelSessionHarness, fixtureJson, okJson } from "./helpers/panel-session-harness.js";

// The recorded fixture: two Links, gateway not running, orphan magpie-gamma.
function magpieStatus(patch = (doc) => doc) {
  return patch(fixtureJson("status-magpie-links"));
}

async function snapshotFor(statusDoc) {
  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") return okJson(statusDoc);
      if (args[0] === "quota") return okJson(fixtureJson("quota-single-ok"));
      if (args[0] === "remove") {
        return okJson({
          schemaVersion: 1,
          harness: "claude",
          removed: args[3],
          pointerCleared: false,
          keychainDeleted: false,
        });
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  await h.session.start();
  return { ...h, snap: h.session.getSnapshot() };
}

const links = (snap) => [...snap.magpie.visibleLinks, ...snap.magpie.hiddenLinks];
const setGateway = (gateway, launchSettings = "ok") => (doc) => {
  Object.assign(doc.harnesses.claude.magpie, { gateway, launchSettings });
  return doc;
};

test("Link cards say the gateway is not running and hold back New Tab", async () => {
  const { session, snap } = await snapshotFor(magpieStatus());
  assert.deepEqual(snap.magpie.gateway, { state: "unreachable", label: "Gateway not running", tone: "warning" });
  for (const card of links(snap)) {
    assert.deepEqual(card.gateway, { state: "unreachable", label: "Gateway not running", tone: "warning" });
    assert.equal(card.actions.newTab.visible, true);
    assert.equal(card.actions.newTab.disabled, true, "a launch would refuse with magpie_gateway_unreachable");
  }
  // Set Default stays available: it only moves the Active Pointer.
  assert.equal(links(snap).find((c) => c.id === "magpie-beta").actions.setDefault.visible, true);
  session.close();
});

test("Link cards show a running gateway calmly and a missing launch setup plainly", async () => {
  let { session, snap } = await snapshotFor(magpieStatus(setGateway("reachable")));
  assert.deepEqual(snap.magpie.gateway, { state: "reachable", label: "Gateway running", tone: "dim" });
  for (const card of links(snap)) {
    assert.deepEqual(card.gateway, { state: "reachable", label: "Gateway running", tone: "dim" });
    assert.equal(card.actions.newTab.disabled, false);
  }
  session.close();

  ({ session, snap } = await snapshotFor(magpieStatus(setGateway("unknown", "missing"))));
  assert.deepEqual(snap.magpie.gateway, { state: "unknown", label: "Magpie launch settings missing", tone: "warning" });
  for (const card of links(snap)) {
    assert.deepEqual(card.gateway, { state: "unknown", label: "Magpie launch settings missing", tone: "warning" });
    assert.equal(card.actions.newTab.disabled, true);
  }
  session.close();
});

test("status from an older herdr-accounts without a magpie section keeps Links launchable", async () => {
  const { session, snap } = await snapshotFor(
    magpieStatus((doc) => {
      delete doc.harnesses.claude.magpie;
      return doc;
    }),
  );
  assert.equal(snap.magpie.gateway, null);
  for (const card of links(snap)) {
    assert.equal(card.gateway, null);
    assert.equal(card.actions.newTab.disabled, false);
  }
  assert.equal(snap.magpie.visible, true, "Links alone still show the section");
  assert.deepEqual(snap.magpie.orphans, []);
  session.close();
});

test("a Machine without Magpie shows no Magpie section", async () => {
  const { session, snap } = await snapshotFor(fixtureJson("status-single-default"));
  assert.equal(snap.magpie.visible, false);
  assert.equal(links(snap).length, 0);
  session.close();
});

test("unreadable Magpie files show Magpie unavailable while other Accounts keep working", async () => {
  const { session, snap } = await snapshotFor(
    magpieStatus((doc) => {
      const h = doc.harnesses.claude;
      h.accounts = h.accounts.filter((a) => a.kind !== "magpie-link");
      h.activeAccount = "work";
      h.activePointer = { state: "ok", value: "work", detail: "" };
      h.magpie = {
        state: "unavailable",
        detail: "Magpie's Preset store cannot be read or is not recognised",
        launchSettings: "missing",
        gateway: "unknown",
        orphans: [],
      };
      return doc;
    }),
  );
  assert.equal(snap.magpie.visible, true);
  assert.deepEqual(snap.magpie.unavailable, {
    label: "Magpie unavailable",
    detail: "Magpie's Preset store cannot be read or is not recognised",
  });
  assert.deepEqual(snap.cards.map((c) => c.id), ["default", "work"]);
  session.close();
});

test("Presets skipped for control characters are named in a Magpie notice", async () => {
  const detail = 'Skipped Presets whose name or Claude Code models contain a control character: "gamma"';
  const { session, snap } = await snapshotFor(
    magpieStatus((doc) => {
      doc.harnesses.claude.magpie.detail = detail;
      return doc;
    }),
  );
  assert.equal(snap.magpie.unavailable, null);
  assert.deepEqual(snap.magpie.notice, { label: "Some Presets skipped", detail });
  session.close();

  const { session: cleanSession, snap: clean } = await snapshotFor(magpieStatus());
  assert.equal(clean.magpie.notice, null);
  cleanSession.close();
});

test("an orphaned Link directory is listed, auto-disarms after 3.5s, and removes only after confirmed Remove without --force", async () => {
  const { session, cx, advance, execCalls, snap } = await snapshotFor(magpieStatus());
  assert.equal(snap.magpie.unavailable, null);
  assert.equal(snap.magpie.orphans.length, 1);
  const [orphan] = snap.magpie.orphans;
  assert.equal(orphan.id, "magpie-gamma");
  assert.equal(orphan.title, "gamma");
  assert.equal(orphan.note, "Preset gone in Magpie · directory kept");
  assert.deepEqual(orphan.remove, {
    visible: true,
    disabled: false,
    disabledHint: null,
    liveSessionCount: 0,
    armed: false,
    label: "Remove",
    confirmCopy: "Deletes this Link's directory. Magpie is untouched.",
  });
  assert.ok(!snap.cards.some((c) => c.id === "magpie-gamma"), "an orphan is not a launchable card");

  // Arm and verify 3.5s auto-disarm works identically to Account cards.
  assert.equal(session.armRemove("magpie-gamma", cx), true);
  assert.equal(session.getSnapshot().magpie.orphans[0].remove.armed, true);
  assert.equal(session.getSnapshot().magpie.orphans[0].remove.label, "Remove?");
  assert.ok(!execCalls.some((c) => c.args[0] === "remove"), "arming alone removes nothing");

  const disarmTimer = cx.afterTimers.find((t) => t.ms === CONFIRM_REMOVE_MS);
  assert.ok(disarmTimer, "orphan remove schedules 3.5s auto-disarm timer");
  advance(CONFIRM_REMOVE_MS + 10);
  disarmTimer.fire();
  assert.equal(session.getSnapshot().magpie.orphans[0].remove.armed, false);
  assert.equal(session.getSnapshot().magpie.orphans[0].remove.label, "Remove");

  // Re-arm and confirm removal (never passes --force).
  assert.equal(session.armRemove("magpie-gamma", cx), true);
  await session.confirmRemove("magpie-gamma");
  const removeArgs = execCalls.find((c) => c.args[0] === "remove")?.args;
  assert.deepEqual(removeArgs, ["remove", "--harness", "claude", "magpie-gamma", "--yes", "--json"]);
  assert.ok(!removeArgs.includes("--force"), "orphan remove must never pass --force");
  session.close();
});

test("an orphan with live sessions cannot be armed for removal", async () => {
  const { session, snap } = await snapshotFor(
    magpieStatus((doc) => {
      doc.harnesses.claude.magpie.orphans[0].liveSessions = [{ pid: 42, sessionId: "s", cwd: "/home/dev/app" }];
      return doc;
    }),
  );
  assert.deepEqual(snap.magpie.orphans[0].remove, {
    visible: true,
    disabled: true,
    disabledHint: "1 live",
    liveSessionCount: 1,
    armed: false,
    label: "Remove",
    confirmCopy: "Deletes this Link's directory. Magpie is untouched.",
  });
  assert.equal(session.armRemove("magpie-gamma"), false);
  session.close();
});
