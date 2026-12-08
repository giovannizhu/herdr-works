// Telemetry Hub lifecycle (ADR 0004, ADR 0014): the hub alone decides when a probe adapter runs.
// Catalog-driven: every probe adapter fed by the Canopy schema's detector -> collector table is
// covered here without a new test, using fake ports, a fake clock, and fake per-mod timers.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CANOPY_ALL_CHIP_IDS, DETECTOR_COLLECTORS, chipIdsFedBy } from "../mods/arbor-pane/core/canopy-schema.js";
import { createTelemetryHub } from "../mods/arbor-pane/core/telemetry-hub.js";
import { CANOPY_PROBE_FACTORIES, makeTimerScheduler } from "../mods/arbor-pane/core/canopy-telemetry.js";
import {
  advanceHost,
  canopyPlacing,
  createFakeMod,
  createTelemetryHost,
  settle,
} from "./support/telemetry-host.js";

const PROBE_IDS = Object.keys(CANOPY_PROBE_FACTORIES);
// Every collector the detector -> collector table names; each must be a hub probe adapter.
const TABLE_COLLECTORS = [...new Set(Object.values(DETECTOR_COLLECTORS).flat())];

function setup(id, canopy) {
  const host = createTelemetryHost(canopy);
  const hub = createTelemetryHub();
  hub.registerProbe(CANOPY_PROBE_FACTORIES[id]());
  return { host, hub };
}

// A probe's observable work: host port calls, plus subscriber wakes (a published snapshot or a
// clock tick that re-renders the bars).
function attachMod(hub, host, name) {
  const mod = createFakeMod(name);
  const onChange = () => {
    host.calls.push({ kind: "wake", mod: name });
    mod.onChange();
  };
  const link = hub.attach({ ports: host.ports, onChange });
  const reconcile = () => link.reconcile(makeTimerScheduler(mod.cx));
  return { mod, link, reconcile };
}

async function fireTimers(mod) {
  for (const t of mod.liveTimers()) t.fn();
  await settle();
}

// A reconcile (a frame) followed by one tick of every armed timer.
async function reconcileAndTick(a) {
  a.reconcile();
  await settle();
  await fireTimers(a.mod);
}

describe("Telemetry Hub lifecycle: catalog", () => {
  it("has a probe adapter for every collector the detector -> collector table names", () => {
    assert.deepEqual([...PROBE_IDS].sort(), [...TABLE_COLLECTORS].sort());
    for (const id of PROBE_IDS) {
      const adapter = CANOPY_PROBE_FACTORIES[id]();
      assert.equal(adapter.id, id);
      assert.ok(Number.isFinite(adapter.version) && adapter.version > 0, id);
      assert.ok(Number.isFinite(adapter.cadenceMs) && adapter.cadenceMs > 0, id);
      assert.ok(chipIdsFedBy(adapter.feeds ?? id).length > 0, `${id} feeds no detector`);
    }
  });
});

for (const id of PROBE_IDS) {
  const fed = chipIdsFedBy(id);
  const unfed = CANOPY_ALL_CHIP_IDS.filter((chip) => !fed.includes(chip));

  describe(`Telemetry Hub lifecycle: ${id}`, () => {
    it("runs zero probes and arms no timer when none of its chips is placed", async () => {
      for (const canopy of [canopyPlacing([]), canopyPlacing(unfed)]) {
        const { host, hub } = setup(id, canopy);
        const a = attachMod(hub, host, "arbor-status");
        a.reconcile();
        host.clock.ms += 60_000;
        a.reconcile();
        await settle();
        assert.equal(host.calls.length, 0, JSON.stringify(host.calls[0]));
        assert.equal(a.mod.liveTimers().length, 0);
        await a.link.detach();
      }
    });

    it("probes once any fed chip is placed, and arms one timer at the adapter cadence", async () => {
      for (const chip of fed) {
        const { host, hub } = setup(id, canopyPlacing([chip]));
        const a = attachMod(hub, host, "arbor-status");
        await reconcileAndTick(a);
        assert.ok(host.calls.length > 0, `${chip} placed but ${id} never probed`);
        const live = a.mod.liveTimers();
        assert.equal(live.length, 1);
        assert.equal(live[0].ms, CANOPY_PROBE_FACTORIES[id]().cadenceMs);
        a.reconcile();
        assert.equal(a.mod.liveTimers().length, 1, "reconcile must not stack timers");
        await a.link.detach();
      }
    });

    it("pauses while the window is not visible and resumes when it is shown again", async () => {
      const { host, hub } = setup(id, canopyPlacing(fed));
      const a = attachMod(hub, host, "arbor-status");
      a.reconcile();
      await hub.flush();
      const timer = a.mod.liveTimers()[0];

      host.state.visible = false;
      a.reconcile();
      const hiddenCalls = host.calls.length;
      assert.equal(a.mod.liveTimers().length, 0, "hidden window keeps a timer armed");
      host.clock.ms += 120_000;
      timer.fn();
      a.reconcile();
      await settle();
      assert.equal(host.calls.length, hiddenCalls, "hidden window still probed");

      host.state.visible = true;
      advanceHost(host);
      await reconcileAndTick(a);
      assert.ok(host.calls.length > hiddenCalls, "shown window never resumed probing");
      assert.equal(a.mod.liveTimers().length, 1);
      await a.link.detach();
    });

    it("replaces a stale adapter version, and keeps a newer one over an older registration", async () => {
      const real = CANOPY_PROBE_FACTORIES[id]();
      const host = createTelemetryHost(canopyPlacing(fed));
      const hub = createTelemetryHub();
      let staleProbes = 0;
      const stale = {
        id,
        version: real.version - 1,
        cadenceMs: real.cadenceMs,
        probe: async () => {
          staleProbes += 1;
        },
      };
      assert.equal(hub.registerProbe(stale), stale);
      const a = attachMod(hub, host, "arbor-status");
      a.reconcile();
      await settle();
      assert.equal(staleProbes, 1);
      const staleTimer = a.mod.liveTimers()[0];

      assert.equal(hub.registerProbe(real), real);
      assert.equal(staleTimer.cancelled, true, "stale adapter's timer survived replacement");
      assert.equal(hub.registerProbe({ ...stale }), real, "an older version replaced a newer one");

      await reconcileAndTick(a);
      assert.equal(staleProbes, 1);
      assert.ok(host.calls.length > 0, "replacement adapter never probed");
      assert.equal(a.mod.liveTimers().length, 1);
      await a.link.detach();
    });

    it("drops results a replaced adapter publishes after replacement", async () => {
      const real = CANOPY_PROBE_FACTORIES[id]();
      const host = createTelemetryHost(canopyPlacing(fed));
      const hub = createTelemetryHub();
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      hub.registerProbe({
        id,
        version: real.version - 1,
        cadenceMs: real.cadenceMs,
        probe: async ({ publish }) => {
          await gate;
          publish.git("late", { branch: "late" });
          publish.machine("late", { health: "ready" });
        },
      });
      const a = attachMod(hub, host, "arbor-status");
      a.reconcile();
      hub.registerProbe(real);
      release();
      await settle();
      assert.equal(hub.getSnapshot().git.late, undefined);
      assert.equal(hub.getSnapshot().machines.late, undefined);
      await a.link.detach();
    });

    it("flush settles when one probe rejects", async () => {
      const { host, hub } = setup(id, canopyPlacing(fed));
      hub.registerProbe({
        id: `${id}-rejecting`,
        feeds: id,
        version: 1,
        cadenceMs: 1000,
        probe: () => Promise.reject(new Error("probe failed")),
      });
      const a = attachMod(hub, host, "arbor-status");
      await reconcileAndTick(a);
      await hub.flush();
      assert.ok(host.calls.length > 0, "the healthy probe must still run");
      await a.link.detach();
    });

    it("detach resolves within its budget even when a probe never settles", async () => {
      const { host, hub } = setup(id, canopyPlacing(fed));
      hub.registerProbe({
        id: `${id}-stuck`,
        feeds: id,
        version: 1,
        cadenceMs: 1000,
        probe: () => new Promise(() => {}),
      });
      const a = attachMod(hub, host, "arbor-status");
      a.reconcile();
      const budgets = [];
      const budget = {
        scheduleEvery() {
          return null;
        },
        after(ms, fn) {
          budgets.push(ms);
          fn();
        },
      };
      await a.link.detach(budget);
      assert.equal(budgets.length, 1);
      assert.ok(budgets[0] < 250, "flush budget must fit Herdr's 250ms quit budget");
    });

    for (const order of [["arbor-status", "arbor-pane"], ["arbor-pane", "arbor-status"]]) {
      it(`attaching ${order.join(" then ")} probes with one timer, and detaching the driving mod keeps telemetry running`, async () => {
        const { host, hub } = setup(id, canopyPlacing(fed));
        const first = attachMod(hub, host, order[0]);
        const second = attachMod(hub, host, order[1]);
        first.reconcile();
        second.reconcile();
        await settle();
        await fireTimers(first.mod);
        await fireTimers(second.mod);
        assert.ok(host.calls.length > 0);
        assert.equal(first.mod.liveTimers().length + second.mod.liveTimers().length, 1);
        const [driver, other] = first.mod.liveTimers().length ? [first, second] : [second, first];

        await driver.link.detach();
        assert.equal(driver.mod.liveTimers().length, 0, "detached mod still holds a timer");
        assert.equal(other.mod.liveTimers().length, 1, "timer did not move to the remaining mod");

        const before = host.calls.length;
        advanceHost(host);
        await fireTimers(other.mod);
        assert.ok(host.calls.length > before, "telemetry stopped after the driving mod detached");

        await other.link.detach();
        assert.equal(other.mod.liveTimers().length, 0, "last detach must cancel every timer");
        assert.equal(hub.isRunning(), false);
      });
    }
  });
}
