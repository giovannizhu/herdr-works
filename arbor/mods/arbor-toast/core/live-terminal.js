// Live Terminal facts read off a `herdr.terminals()` entry: which machine its address names and
// whether Herdr reports it ended. GPUI-free; mirrored byte-for-byte into arbor-sidebar and
// arbor-toast (arbor/mirrors.json).
//
// Address format: a terminal on this computer has a bare core id with no "/" (`t1x`, as
// `hc ls --json` lists it); a terminal on another machine is `<machine>/<id>`, where `<machine>`
// is its `hc machine ls` / `machines()` name (Herdr's `herdr.d.ts`). Parse addresses
// only here.

/** The machine name a terminal address (or remote Session key) names, or null for this computer. */
export function terminalMachine(address) {
  if (typeof address !== "string") return null;
  const slash = address.indexOf("/");
  return slash > 0 ? address.slice(0, slash) : null;
}

/** True when Herdr reports the terminal finished or exited. */
export function isTerminalEnded(terminal) {
  if (!terminal || typeof terminal !== "object") return false;
  const state = typeof terminal.state === "string" ? terminal.state.toLowerCase() : "";
  return state === "finished" || state === "exited" || terminal.exited === true;
}

/**
 * True when `machine`'s layout (null: this computer) has loaded from a reachable core, per
 * `herdr.machines()`. Only then does a terminal missing from `terminals()` mean it ended: while a
 * machine is loading, offline, or unlisted, its terminals may come back.
 */
export function machineLayoutReady(machines, machine) {
  if (!Array.isArray(machines)) return false;
  const name = machine ?? null;
  return machines.some((m) => m && (m.name ?? null) === name && m.layout === "ready");
}
