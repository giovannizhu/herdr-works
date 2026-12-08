// Ending a Child Terminal from its sidebar row: the row's trailing-slot description
// exposes a hover close slot (guarded two-click for a working or blocked agent, one click
// otherwise, never pinnable or detachable), and the controller ends the terminal by address.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { childTerminalTrailingSlots } from "../mods/arbor-sidebar/core/session-row.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { childTerminalCloseTarget, createConfirmGuard } from "../mods/arbor-sidebar/core/confirm-guard.js";

function makeHost() {
  const calls = { run: [], shared: new Map(), storage: new Map() };
  const host = {
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    shared: (key) => calls.shared.get(key),
    setShared: (key, value) => calls.shared.set(key, value),
    readStorage: (key) => calls.storage.get(key),
    writeStorage: (key, value) => calls.storage.set(key, value),
  };
  return { host, calls };
}

describe("Child Terminal row trailing slots", () => {
  it("shows a guarded close beside the status on hover for a working or blocked agent", () => {
    for (const status of ["working", "blocked"]) {
      assert.deepEqual(childTerminalTrailingSlots({ status }, { hovered: true }), {
        pin: null,
        status: { kind: "status", status },
        close: { kind: "close", guarded: true },
      });
      assert.deepEqual(childTerminalTrailingSlots({ status }, { hovered: true, confirmingClose: true }), {
        pin: null,
        status: { kind: "status", status },
        close: { kind: "confirm" },
      });
    }
  });

  it("shows a one-click close on hover for an idle, done, or plain-shell terminal", () => {
    for (const status of ["idle", "done", null]) {
      assert.deepEqual(childTerminalTrailingSlots({ status }, { hovered: true }), {
        pin: null,
        status: { kind: "close" },
      });
    }
  });

  it("keeps only the status at rest and is never pinnable or detachable", () => {
    assert.deepEqual(childTerminalTrailingSlots({ status: "working", pinned: true }), {
      pin: null,
      status: { kind: "status", status: "working" },
    });
    assert.deepEqual(childTerminalTrailingSlots({ status: "idle", pinned: true }), {
      pin: null,
      status: null,
    });
  });
});

describe("ArborController.endChildTerminal", () => {
  it("kills a local Child Terminal by its bare address", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    assert.equal(controller.endChildTerminal({ kind: "child-terminal", address: "t2", machine: null }), true);
    assert.deepEqual(calls.run, [{ cmd: "terminal.kill", args: { terminal: "t2" } }]);
  });

  it("kills a remote Child Terminal by its machine-qualified address", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    controller.endChildTerminal({ kind: "child-terminal", address: "vps/t9", machine: "vps" });
    assert.deepEqual(calls.run, [{ cmd: "terminal.kill", args: { terminal: "vps/t9" } }]);
  });

  it("never qualifies a bare address with the row's machine id, which can name the local host", () => {
    // Herdr already prefixes every remote id (`vps/t9`), so a bare address is local whatever the
    // row's machine says, the same rule pane.focus / pane.close follow.
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    controller.endChildTerminal({ kind: "child-terminal", address: "t2", machine: "studio-mac" });
    assert.deepEqual(calls.run, [{ cmd: "terminal.kill", args: { terminal: "t2" } }]);
  });

  it("does nothing without an address", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    assert.equal(controller.endChildTerminal({ kind: "child-terminal" }), false);
    assert.equal(controller.endChildTerminal(null), false);
    assert.deepEqual(calls.run, []);
  });
});

describe("Child Terminal close goes through the Confirm Guard", () => {
  it("needs a second click only while the agent is working or blocked", () => {
    for (const [status, first] of [
      ["working", "armed"],
      ["blocked", "armed"],
      ["idle", "closed"],
      ["done", "closed"],
      [null, "closed"],
    ]) {
      const guard = createConfirmGuard();
      let ended = 0;
      const target = childTerminalCloseTarget({ address: "t9", status });
      assert.equal(guard.step(target, { onConfirm: () => ended++ }), first, String(status));
      if (first === "armed") {
        assert.equal(guard.isArmed(target), true);
        assert.equal(ended, 0);
        assert.equal(guard.step(target, { onConfirm: () => ended++ }), "confirmed");
      }
      assert.equal(ended, 1, String(status));
    }
  });

  it("keys each Child Terminal apart from Sessions and other Child Terminals", () => {
    const guard = createConfirmGuard();
    const a = childTerminalCloseTarget({ address: "t9", status: "working" });
    const b = childTerminalCloseTarget({ address: "t10", status: "working" });
    guard.step(a);
    assert.equal(guard.isArmed(a), true);
    assert.equal(guard.isArmed(b), false);
  });
});
