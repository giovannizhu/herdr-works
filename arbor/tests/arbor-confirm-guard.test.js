import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { AGENT_STATUSES } from "../mods/arbor-sidebar/core/agent-status.js";
import {
  CONFIRM_RESET_MS,
  END_PILL_HEIGHT_PX,
  END_PILL_SLOT_GAP_PX,
  END_PILL_SLOT_PX,
  END_PILL_WIDTH_PX,
  agentCloseTarget,
  alwaysGuardedTarget,
  createConfirmGuard,
  sessionRowCloseTarget,
  splitPaneCloseTarget,
} from "../mods/arbor-sidebar/core/confirm-guard.js";
import { LOCALE_CATALOGS, SUPPORTED_LOCALES } from "../mods/arbor-pane/core/i18n.js";
import { paneCloseTarget } from "../mods/arbor-pane/core/confirm-guard.js";
import { orderedTrailingSlots, sessionTrailingSlots } from "../mods/arbor-sidebar/core/session-row.js";
import { TRAILING_SLOT_GAP, TRAILING_SLOT_PX } from "../mods/arbor-sidebar/core/row-geometry.js";

// A fake timer port: `after(ms, fn)` records a pending timer that the test fires or inspects.
function fakeTimer() {
  const pending = [];
  return {
    pending,
    after(ms, fn) {
      const entry = { ms, fn, cancelled: false };
      pending.push(entry);
      return { cancel: () => { entry.cancelled = true; } };
    },
    live: () => pending.filter((e) => !e.cancelled),
    fireAll(arg) {
      for (const e of pending.splice(0)) if (!e.cancelled) e.fn(arg);
    },
  };
}

const live = (key) => agentCloseTarget(key, "working");

describe("Confirm Guard lifecycle", () => {
  it("arms on the first click, confirms on the second, and expires after the reset window", () => {
    const timer = fakeTimer();
    let resets = 0;
    const guard = createConfirmGuard({ timer, onReset: () => { resets += 1; } });
    let confirms = 0;
    const onConfirm = () => { confirms += 1; };

    assert.equal(guard.step(live("session:a"), { onConfirm }), "armed");
    assert.equal(confirms, 0);
    assert.equal(guard.isArmed(live("session:a")), true);
    assert.equal(timer.live().length, 1);
    assert.equal(timer.live()[0].ms, 3500);
    assert.equal(CONFIRM_RESET_MS, 3500);

    assert.equal(guard.step(live("session:a"), { onConfirm }), "confirmed");
    assert.equal(confirms, 1);
    assert.equal(guard.isArmed(live("session:a")), false);

    guard.step(live("session:a"), { onConfirm });
    timer.fireAll();
    assert.equal(guard.isArmed(live("session:a")), false, "expiry disarms");
    assert.equal(resets, 1, "expiry reports the change so the surface redraws");
    assert.equal(guard.step(live("session:a"), { onConfirm }), "armed", "after expiry a click arms again");
    assert.equal(confirms, 1);
  });

  it("re-arming restarts the window instead of racing the earlier timer", () => {
    const timer = fakeTimer();
    const guard = createConfirmGuard({ timer });
    guard.step(live("session:a"));
    guard.step(live("session:b"));
    assert.equal(timer.live().length, 1, "only one pending reset at a time");
    assert.equal(timer.pending[0].cancelled, true, "arming b cancels a's reset");
    timer.pending[0].fn();
    assert.equal(guard.isArmed(live("session:b")), true, "a stale expiry never disarms the newer arm");
    timer.fireAll();
    assert.equal(guard.isArmed(live("session:b")), false);
  });

  it("cancels the pending reset on confirm, clear, and hover disarm", () => {
    for (const [label, end] of [
      ["confirm", (g) => g.step(live("k"))],
      ["clear", (g) => g.clear()],
      ["clear key", (g) => g.clear("k")],
      ["hover leave", (g) => g.hover("k", false)],
      ["hover other", (g) => g.hover("other", true)],
    ]) {
      const timer = fakeTimer();
      const guard = createConfirmGuard({ timer });
      guard.step(live("k"));
      end(guard);
      assert.equal(guard.armedKey, null, label);
      assert.equal(timer.live().length, 0, `${label} cancels the reset`);
    }
  });

  it("disarms on hover leave of the armed key or entry into another, not otherwise", () => {
    const guard = createConfirmGuard({ timer: fakeTimer() });
    guard.step(live("k"));
    assert.equal(guard.hover("k", true), false, "re-entering the armed target keeps it armed");
    assert.equal(guard.hover("other", false), false, "leaving another target keeps it armed");
    assert.equal(guard.isArmed(live("k")), true);
    assert.equal(guard.hover("k", false), true);
    assert.equal(guard.isArmed(live("k")), false);
    assert.equal(guard.hover("k", false), false, "nothing armed: nothing to report");
  });

  it("disarms and cancels the reset when an armed target stops being guarded", () => {
    const timer = fakeTimer();
    const guard = createConfirmGuard({ timer });
    guard.step(live("pane:1"));
    assert.equal(guard.isArmed(agentCloseTarget("pane:1", "blocked")), true, "still live: stays armed");
    assert.equal(timer.live().length, 1);
    assert.equal(guard.isArmed(agentCloseTarget("pane:1", "done")), false);
    assert.equal(timer.live().length, 0, "status disarm cancels the reset");
    assert.equal(
      guard.isArmed(live("pane:1")),
      false,
      "a return to Working needs a fresh first click",
    );
    assert.equal(guard.step(live("pane:1")), "armed");
  });

  it("never calls back after dispose", () => {
    const timer = fakeTimer();
    let resets = 0;
    const guard = createConfirmGuard({ timer, onReset: () => { resets += 1; } });
    guard.step(live("k"));
    const [entry] = timer.pending;
    guard.dispose();
    assert.equal(entry.cancelled, true, "dispose cancels the pending reset");
    entry.fn();
    assert.equal(resets, 0, "an expiry that still arrives is ignored");
    let confirms = 0;
    assert.equal(guard.step(live("k"), { onConfirm: () => { confirms += 1; } }), "ignored");
    assert.equal(confirms, 0);
    assert.equal(timer.live().length, 0, "a disposed guard schedules nothing");
  });

  it("always-guarded targets arm whatever happens and never close on one click", () => {
    const guard = createConfirmGuard({ timer: fakeTimer() });
    let forgets = 0;
    const forget = alwaysGuardedTarget("ws-1");
    assert.equal(guard.step(forget, { onConfirm: () => { forgets += 1; } }), "armed");
    assert.equal(guard.isArmed(forget), true);
    assert.equal(guard.step(forget, { onConfirm: () => { forgets += 1; } }), "confirmed");
    assert.equal(forgets, 1);
    assert.equal(guard.step(alwaysGuardedTarget(null), { onConfirm: () => { forgets += 1; } }), "ignored");
    assert.equal(forgets, 1, "a keyless always-guarded target never runs");
  });
});

describe("Confirm Guard: one live-agent rule on every close surface", () => {
  // Spec: an agent-close target is guarded exactly while the agent is Working or Needs you
  // (a raw Herdr `error` shows as Needs you). Literal, so it cannot drift with the code.
  const LIVE = new Set(["working", "blocked", "error"]);
  const STATUSES = [...AGENT_STATUSES, "error", "mystery", "", null, undefined];

  it("covers every Agent Status value", () => {
    assert.deepEqual([...AGENT_STATUSES].sort(), ["blocked", "done", "ended", "idle", "working"]);
  });

  for (const status of STATUSES) {
    const live = LIVE.has(status);

    it(`sidebar row × ${live ? "is" : "is not"} guarded for status ${JSON.stringify(status)}`, () => {
      for (const pinnable of [true, false]) {
        const slots = sessionTrailingSlots({ status, pinned: false }, { hovered: true, pinnable });
        const close = slots.close ?? slots.status;
        assert.equal(close?.kind, "close");
        assert.equal(Boolean(close.guarded), live);
      }
      const guard = createConfirmGuard({ timer: fakeTimer() });
      assert.equal(
        guard.step(sessionRowCloseTarget({ key: "t-1", status })),
        live ? "armed" : "closed",
      );
      assert.equal(
        guard.step(splitPaneCloseTarget({ key: "tab-1:p-2", status })),
        live ? "armed" : "closed",
      );
    });

    it(`pane header × ${live ? "is" : "is not"} guarded for status ${JSON.stringify(status)}`, () => {
      const guard = createConfirmGuard({ timer: fakeTimer() });
      let closes = 0;
      const result = guard.step(paneCloseTarget({ pane: "p-1", status }), { onConfirm: () => { closes += 1; } });
      assert.equal(result, live ? "armed" : "closed");
      assert.equal(closes, live ? 0 : 1);
    });
  }

  it("sidebar rows and the pane header draw the End? pill from the guard's geometry", () => {
    assert.equal(END_PILL_SLOT_PX, TRAILING_SLOT_PX);
    assert.equal(END_PILL_SLOT_GAP_PX, TRAILING_SLOT_GAP);
    assert.equal(END_PILL_WIDTH_PX, 42);
    assert.equal(END_PILL_HEIGHT_PX, 20);
    const confirm = orderedTrailingSlots(
      sessionTrailingSlots({ status: "working" }, { hovered: true, confirmingClose: true }),
    ).at(-1);
    assert.deepEqual(confirm, { kind: "confirm", width: END_PILL_WIDTH_PX });
  });
});

describe("Confirm Guard is the only owner of guard rules and timers", () => {
  const MODS = new URL("../mods/", import.meta.url);
  const CALL_SITES = [
    "arbor-sidebar/session-rows.js",
    "arbor-sidebar/settings-dialog.js",
    "arbor-status/settings-canopy.js",
    "arbor-status/composer-view.js",
    "arbor-sidebar/core/session-row.js",
    "arbor-pane/main.js",
  ];

  it("leaves no pane-only close guard, sidebar guard predicate, or call-site reset timer", () => {
    assert.equal(fs.existsSync(new URL("arbor-pane/core/close-guard.js", MODS)), false);
    for (const file of CALL_SITES) {
      const src = fs.readFileSync(new URL(file, MODS), "utf8");
      assert.doesNotMatch(src, /requiresCloseConfirmation|LIVE_GUARD_STATUSES|ACTIVE_STATUSES/, file);
      assert.doesNotMatch(src, /scheduleReset|closeGuardTimer|stepConfirmGuard|clearConfirmGuard/, file);
      assert.doesNotMatch(src, /new Set\(\[\s*"working",\s*"blocked"/, `${file} keeps no live-status set`);
    }
  });

  it("localizes the pane header End? pill with the sidebar's wording in every locale", () => {
    assert.equal(SUPPORTED_LOCALES.length, 8);
    for (const { code: locale } of SUPPORTED_LOCALES) {
      const catalog = LOCALE_CATALOGS[locale];
      assert.ok(catalog["pane.action.confirmClose"], `${locale} has a confirm label`);
      assert.equal(catalog["pane.action.confirmClose"], catalog["sidebar.action.confirmEnd"], locale);
      assert.equal(catalog["pane.action.confirmCloseTooltip"], catalog["sidebar.action.confirmEndPaneTooltip"], locale);
    }
  });
});
