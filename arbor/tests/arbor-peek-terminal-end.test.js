import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { syncPeekTerminalEnd } from "../mods/arbor-toast/core/peek-window.js";
import { isTerminalEnded, terminalMachine } from "../mods/arbor-toast/core/live-terminal.js";

const OWNERS_KEY = "herdr-works.arbor.openPipOwners";
const OVERLAYS_KEY = "herdr-works.arbor.openPipOverlays";
const OPEN_PIPS_KEY = "herdr-works.arbor.openPips";

// A fake `herdr` module with the calls the Peek header makes live: terminals(), machines(),
// shared()/setShared() for the open-Peek registry, and closeOverlay().
function fakeHerdr({ terminals = [], machines = [{ name: null, layout: "ready" }], registry = {} } = {}) {
  const store = {
    [OPEN_PIPS_KEY]: registry.openPips ?? [],
    [OWNERS_KEY]: registry.owners ?? {},
    [OVERLAYS_KEY]: registry.overlays ?? {},
  };
  const host = {
    terminalsValue: terminals,
    machinesValue: machines,
    closed: [],
    store,
    terminals: () => {
      if (host.terminalsValue instanceof Error) throw host.terminalsValue;
      return host.terminalsValue;
    },
    machines: () => host.machinesValue,
    shared: (key) => store[key],
    setShared: (key, value) => {
      store[key] = value;
    },
    closeOverlay: (id) => host.closed.push(id),
  };
  return host;
}

// A fake render `cx` whose timers run only when the test flushes them.
function fakeCx() {
  const pending = [];
  return {
    pending,
    timer: { after: (ms, fn) => pending.push({ ms, fn }) },
    flush() {
      while (pending.length) pending.shift().fn();
    },
  };
}

function registeredFor(terminal, token, overlay) {
  return { openPips: [terminal], owners: { [terminal]: token }, overlays: { [terminal]: overlay } };
}

// One render of a Peek header for `terminal`.
function render(watch, host, cx, { terminal = "t7", overlay = "ov-1", fallbackOverlay = null, pipToken = "tok-a" } = {}) {
  return syncPeekTerminalEnd(watch, { terminal, overlay, fallbackOverlay, pipToken }, host, cx);
}

describe("Peek Window closes when its terminal ends", () => {
  it("closes its window, after the render, and releases its registry entry once its terminal leaves Herdr's list", () => {
    const host = fakeHerdr({ terminals: [{ address: "t7" }, { address: "t8" }], registry: registeredFor("t7", "tok-a", "ov-1") });
    const cx = fakeCx();
    let watch = render(null, host, cx);
    host.terminalsValue = [{ address: "t8" }];
    watch = render(watch, host, cx);
    assert.deepEqual(host.closed, [], "the close waits for a timer, outside the render");
    assert.equal(cx.pending[0].ms, 0);
    cx.flush();
    assert.deepEqual(host.closed, ["ov-1"]);
    assert.deepEqual(host.store[OPEN_PIPS_KEY], []);
    assert.deepEqual(host.store[OWNERS_KEY], {});
    // Later renders of the closing window don't close it again.
    render(watch, host, cx);
    cx.flush();
    assert.deepEqual(host.closed, ["ov-1"]);
  });

  it("closes when Herdr still lists the terminal but reports it exited", () => {
    const host = fakeHerdr({ terminals: [{ address: "t7", state: "live" }] });
    const cx = fakeCx();
    const watch = render(null, host, cx);
    host.terminalsValue = [{ address: "t7", state: "exited" }];
    render(watch, host, cx);
    cx.flush();
    assert.deepEqual(host.closed, ["ov-1"]);
  });

  it("closes a Peek whose terminal ended before its first render (a short-lived Child Terminal)", () => {
    const host = fakeHerdr({ terminals: [{ address: "t8" }] });
    const cx = fakeCx();
    render(null, host, cx);
    cx.flush();
    assert.deepEqual(host.closed, ["ov-1"]);
  });

  it("closes when the last terminal on this computer ends", () => {
    const host = fakeHerdr({ terminals: [{ address: "t7" }] });
    const cx = fakeCx();
    const watch = render(null, host, cx);
    host.terminalsValue = [];
    render(watch, host, cx);
    cx.flush();
    assert.deepEqual(host.closed, ["ov-1"]);
  });

  it("keeps the window open while its machine's layout is still loading (cold start)", () => {
    const host = fakeHerdr({ terminals: [], machines: [{ name: null, layout: "loading" }] });
    const cx = fakeCx();
    render(null, host, cx);
    cx.flush();
    assert.deepEqual(host.closed, []);
  });

  it("keeps the window open when Herdr's terminal list can't be read", () => {
    for (const bad of [null, undefined, new Error("core gone")]) {
      const host = fakeHerdr({ terminals: [{ address: "t7" }] });
      const cx = fakeCx();
      const watch = render(null, host, cx);
      host.terminalsValue = bad;
      render(watch, host, cx);
      cx.flush();
      assert.deepEqual(host.closed, [], `read returned ${bad}`);
    }
  });

  it("closes when the last terminal on a connected remote machine ends", () => {
    const machines = [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }];
    const host = fakeHerdr({ terminals: [{ address: "vps/t3" }, { address: "t1" }], machines });
    const cx = fakeCx();
    const watch = render(null, host, cx, { terminal: "vps/t3", overlay: "ov-2" });
    host.terminalsValue = [{ address: "t1" }];
    render(watch, host, cx, { terminal: "vps/t3", overlay: "ov-2" });
    cx.flush();
    assert.deepEqual(host.closed, ["ov-2"]);
  });

  it("keeps a remote terminal's window open while its machine is unavailable, loading, or unlisted", () => {
    for (const machines of [
      [{ name: null, layout: "ready" }, { name: "vps", layout: "unavailable" }],
      [{ name: null, layout: "ready" }, { name: "vps", layout: "loading" }],
      [{ name: null, layout: "ready" }],
    ]) {
      const host = fakeHerdr({ terminals: [{ address: "vps/t3" }, { address: "t1" }], machines });
      const cx = fakeCx();
      const watch = render(null, host, cx, { terminal: "vps/t3", overlay: "ov-2" });
      host.terminalsValue = [{ address: "t1" }];
      render(watch, host, cx, { terminal: "vps/t3", overlay: "ov-2" });
      cx.flush();
      assert.deepEqual(host.closed, [], JSON.stringify(machines));
    }
  });

  it("closes by the overlay id the header remembers when this render's props carry none", () => {
    const host = fakeHerdr({ terminals: [{ address: "t8" }] });
    const cx = fakeCx();
    render(null, host, cx, { overlay: null, fallbackOverlay: "ov-remembered" });
    cx.flush();
    assert.deepEqual(host.closed, ["ov-remembered"]);
  });

  it("waits for an overlay id before it releases anything", () => {
    const host = fakeHerdr({ terminals: [{ address: "t8" }], registry: registeredFor("t7", "tok-a", "ov-1") });
    const cx = fakeCx();
    const watch = render(null, host, cx, { overlay: null, fallbackOverlay: null });
    cx.flush();
    assert.deepEqual(host.store[OWNERS_KEY], { t7: "tok-a" }, "no release while the window can't be closed");
    render(watch, host, cx, { overlay: "ov-1" });
    cx.flush();
    assert.deepEqual(host.closed, ["ov-1"]);
    assert.deepEqual(host.store[OWNERS_KEY], {});
  });

  it("releases only its own claim: a newer window's entry for the terminal stays", () => {
    const host = fakeHerdr({ terminals: [{ address: "t8" }], registry: registeredFor("t7", "tok-new", "ov-new") });
    const cx = fakeCx();
    render(null, host, cx, { pipToken: "tok-old", overlay: "ov-old" });
    cx.flush();
    assert.deepEqual(host.closed, ["ov-old"]);
    assert.deepEqual(host.store[OWNERS_KEY], { t7: "tok-new" });
  });

  it("leaves other Peek Windows alone: each closes only for its own terminal", () => {
    const host = fakeHerdr({ terminals: [{ address: "t7" }, { address: "t8" }] });
    const cx = fakeCx();
    let a = render(null, host, cx, { terminal: "t7", overlay: "ov-7" });
    let b = render(null, host, cx, { terminal: "t8", overlay: "ov-8" });
    host.terminalsValue = [{ address: "t8" }];
    a = render(a, host, cx, { terminal: "t7", overlay: "ov-7" });
    b = render(b, host, cx, { terminal: "t8", overlay: "ov-8" });
    cx.flush();
    assert.deepEqual(host.closed, ["ov-7"]);
  });
});

describe("Live Terminal facts", () => {
  it("reads a terminal's machine from its address: bare ids are this computer, <machine>/<id> is remote", () => {
    assert.equal(terminalMachine("t1x"), null);
    assert.equal(terminalMachine("vps/t3"), "vps");
    assert.equal(terminalMachine("my-box/t4c"), "my-box");
    assert.equal(terminalMachine(""), null);
    assert.equal(terminalMachine(null), null);
  });

  it("calls a terminal ended when Herdr reports it finished or exited", () => {
    assert.equal(isTerminalEnded({ address: "t1", state: "live" }), false);
    assert.equal(isTerminalEnded({ address: "t1" }), false);
    assert.equal(isTerminalEnded({ address: "t1", state: "finished" }), true);
    assert.equal(isTerminalEnded({ address: "t1", state: "Exited" }), true);
    assert.equal(isTerminalEnded({ address: "t1", exited: true }), true);
    assert.equal(isTerminalEnded(null), false);
  });
});
