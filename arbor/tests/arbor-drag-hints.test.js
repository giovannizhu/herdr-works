import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pinSlotFor } from "../mods/arbor-sidebar/core/pin-drag.js";
import { createPinStore, describePinZone } from "../mods/arbor-sidebar/core/pin-store.js";

// Apply one sidebar drop through a Pin Store over `pins`; returns the resulting list.
function applySidebarPinDrop(pins, drop) {
  let live = pins;
  const store = createPinStore({ readShared: () => live, setShared: (v) => (live = v) });
  store.apply({ type: "dropInParent", ...drop });
  return store.read();
}

const src = (p) => readFileSync(new URL(`../mods/${p}`, import.meta.url), "utf8");
const pinIdOf = (key) => `session:${key}`;

function zoneOf(keys, pinnedKeys) {
  const ranks = new Map(pinnedKeys.map((k, i) => [pinIdOf(k), i]));
  const children = keys.map((key) => ({ kind: "session", key }));
  return describePinZone("ws:a", children, ranks);
}
const drag = (key) => ({ parentKey: "ws:a", entry: { kind: "session", key } });

describe("Pin Slot shown from drag start", () => {
  it("sits before the first unpinned row and pins there", () => {
    const zone = zoneOf(["p1", "u1", "u2"], ["p1"]);
    assert.equal(pinSlotFor(zone[0], drag("u2")), null);
    const slot = pinSlotFor(zone[1], drag("u2"));
    assert.equal(slot.where, "before");
    assert.equal(slot.mode, "pin");
    assert.equal(pinSlotFor(zone[2], drag("u2")), null);
    const pins = [{ kind: "session", key: "p1" }];
    const next = applySidebarPinDrop(pins, { item: drag("u2").entry, itemParentKey: "ws:a", target: slot.target, place: "before" });
    assert.deepEqual(next.map((p) => p.key), ["p1", "u2"]);
  });

  it("offers unpin for a pinned row and applies it", () => {
    const zone = zoneOf(["p1", "p2", "u1"], ["p1", "p2"]);
    const slot = pinSlotFor(zone[2], drag("p1"));
    assert.equal(slot.mode, "unpin");
    const pins = [{ kind: "session", key: "p1" }, { kind: "session", key: "p2" }];
    const next = applySidebarPinDrop(pins, { item: drag("p1").entry, itemParentKey: "ws:a", target: slot.target, place: "before" });
    assert.deepEqual(next.map((p) => p.key), ["p2"]);
  });

  it("goes after the last row when every row is pinned, and ignores other parents", () => {
    const zone = zoneOf(["p1", "p2"], ["p1", "p2"]);
    assert.equal(pinSlotFor(zone[0], drag("p1")), null);
    const slot = pinSlotFor(zone[1], drag("p1"));
    assert.equal(slot.where, "after");
    assert.equal(slot.mode, "unpin");
    assert.equal(pinSlotFor(zone[1], { parentKey: "ws:b", entry: { kind: "session", key: "x" } }), null);
    assert.equal(pinSlotFor(zone[1], null), null);
  });

  it("puts the first row's slot on top when nothing is pinned yet", () => {
    const zone = zoneOf(["u1", "u2"], []);
    const slot = pinSlotFor(zone[0], drag("u2"));
    assert.equal(slot.where, "before");
    assert.equal(slot.mode, "pin");
    const next = applySidebarPinDrop([], { item: drag("u2").entry, itemParentKey: "ws:a", target: slot.target, place: "before" });
    assert.deepEqual(next.map((p) => p.key), ["u2"]);
  });

  it("wires the Pin Slot and the always-on detach banner into the sidebar views", () => {
    const pinDrag = src("arbor-sidebar/sidebar-pin-drag.js");
    assert.match(pinDrag, /pinSlotFor\(zone, drag\.pin\)/);
    assert.match(pinDrag, /sidebar\.drop\.pinHere/);
    assert.match(pinDrag, /sidebar\.drop\.unpinHere/);
    const rows = src("arbor-sidebar/session-rows.js");
    assert.match(rows, /isLocalDetachDrag\(view, session\)/);
    assert.match(rows, /sidebar\.drop\.detachPending/);
    assert.match(rows, /sidebar\.drop\.detachArmed/);
  });
});
