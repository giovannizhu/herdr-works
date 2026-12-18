// What has keyboard focus, in the shape the Dictation controller's `focus()` port returns.
// GPUI-free: the caller passes Herdr's live reads (`focused()`, `agents()`, `panes()`).

/** The machine a terminal address names (`<machine>/<id>`), or null for this computer (bare id). */
export function terminalMachine(address) {
  if (typeof address !== "string") return null;
  const slash = address.indexOf("/");
  return slash > 0 ? address.slice(0, slash) : null;
}

/**
 * The terminal that holds keyboard focus, whether it runs an agent, its Capsule label
 * ("Claude Code · api"), and its live folder on its machine (where the Hint's git facts are read). Null when nothing has focus; `terminal: null` when a mod pane has it.
 * An agent is a terminal whose program reports a status (`agents()`), or a program Herdr's table
 * marks as an agent before its first report.
 */
export function readFocus({ focused, agents, panes }) {
  if (!focused) return null;
  // `shown` (a terminal shown in the pane in place of its own) then `terminal`: the one that gets
  // terminal commands, terminal.paste included. Not `agent`: that is the agent an agent block
  // shows, whatever has keyboard focus.
  const terminal = focused.shown ?? focused.terminal ?? null;
  if (!terminal) return { terminal: null, isAgent: false, label: "A mod", machine: null, folder: null };
  const agent = (agents ?? []).find((a) => a?.address === terminal) ?? null;
  const pane = (panes ?? []).find((p) => p?.terminal === terminal) ?? null;
  const program = agent?.program ?? pane?.program ?? null;
  const isAgent = Boolean(agent) || program?.agent === true;
  const name = agent?.pane_name || pane?.name || program?.name || agent?.app || "This terminal";
  const place = agent?.tab_name || agent?.space_name || null;
  return {
    terminal,
    isAgent,
    label: place && place !== name ? `${name} · ${place}` : name,
    machine: terminalMachine(terminal),
    folder: pane?.cwd ?? focused.cwd ?? null,
  };
}
