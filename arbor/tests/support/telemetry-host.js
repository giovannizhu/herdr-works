// Fake Herdr host for Telemetry Hub lifecycle tests: fake ports, a fake clock, and fake
// per-mod `cx.timer.every` schedulers. Every port call is recorded so a test can count probes.

export function baseRuntimeState(canopy) {
  return {
    home: "/home/dev",
    platform: "linux",
    wsl: false,
    visible: true,
    canopy,
    machines: [{ name: null, layout: "ready" }],
    spaces: [
      {
        id: "sp1",
        active: true,
        machine: null,
        folder: "/home/dev/repo",
        tabs: [{ id: "tab1", active: true, working_since: 900_000 }],
      },
    ],
    panes: [
      { pane: "p1", tab: "tab1", cwd: "/home/dev/repo", program: { key: "shell", shell: true } },
      {
        pane: "p2",
        terminal: "t2",
        tab: "tab1",
        cwd: "/home/dev/repo",
        status: "working",
        program: { key: "claude", name: "Claude Code", agent: true },
      },
    ],
    terminals: [
      { address: "t2", pid: 4000, foreground: { pid: 4001, argv: ["claude"], cwd: "/home/dev/repo" }, turn: 1, status: "working" },
    ],
    focused: { pane: "p2", terminal: "t2" },
  };
}

/** Canopy with only `chipIds` placed on the visible Status Bar (an empty list places nothing). */
export function canopyPlacing(chipIds) {
  return {
    paneHeader: { reveal: "always", left: [], right: [] },
    statusBar: { visible: true, left: [...chipIds], right: [] },
  };
}

/**
 * Changes what every collector keys on, as a busy user would: the active folder moves, the
 * agent finishes a turn, and enough time passes for any per-collector cache to expire.
 */
export function advanceHost(host) {
  host.clock.ms += 15 * 60_000;
  host.state.spaces[0].folder = `${host.state.spaces[0].folder}/next`;
  for (const terminal of host.state.terminals) terminal.turn += 1;
}

export function createTelemetryHost(canopy) {
  const clock = { ms: 1_000_000 };
  const calls = [];
  const state = baseRuntimeState(canopy);

  const ports = {
    now: () => clock.ms,
    readRuntimeState: () => state,
    getRuntimeState: () => state,
    settings: () => ({}),
    async exec(cmd, args, opts) {
      calls.push({ kind: "exec", cmd, args, opts });
      if (cmd === "git") {
        return { code: 0, stdout: "# branch.head main\n# branch.ab +1 -0\n", stderr: "" };
      }
      if (cmd === "df") {
        return {
          code: 0,
          stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 200 50 150 25% /\n",
          stderr: "",
        };
      }
      return { code: 1, stdout: "", stderr: "" };
    },
    async readTextFile(filePath, opts) {
      calls.push({ kind: "read", filePath, opts });
      if (filePath === "/proc/sys/kernel/ostype") return "Linux\n";
      if (filePath === "/proc/stat") return `cpu  ${1000 + calls.length} 0 500 8500 0 0 0 0\n`;
      if (filePath === "/proc/meminfo") return "MemTotal: 16777216 kB\nMemAvailable: 8388608 kB\n";
      if (filePath === "/proc/net/dev") return "Inter-|\n face |\n eth0: 1000 0 0 0 0 0 0 0 500 0 0 0 0 0 0 0\n";
      return null;
    },
    async hc() {
      calls.push({ kind: "hc" });
      return { code: 1, stdout: "", stderr: "" };
    },
  };

  return { clock, calls, state, ports };
}

/** A fake mod: its `cx.timer.every` records timers so a test can fire or inspect them. */
export function createFakeMod(name) {
  const timers = [];
  const cx = {
    timer: {
      every(ms, fn) {
        const entry = { mod: name, ms, fn, cancelled: false };
        timers.push(entry);
        return {
          cancel() {
            entry.cancelled = true;
          },
          is_done() {
            return entry.cancelled;
          },
        };
      },
    },
  };
  let wakes = 0;
  return {
    name,
    cx,
    timers,
    liveTimers: () => timers.filter((t) => !t.cancelled),
    onChange: () => {
      wakes += 1;
    },
    wakes: () => wakes,
  };
}

export async function settle() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
}
