// GPUI-free platform and time helpers shared by the Agent Transcript Adapters, the session and
// Account Usage collectors, and Session History: which shell a host speaks, and timestamps in
// whatever shape an agent's files carry them.
// Mirrored byte-for-byte into arbor-sidebar, arbor-toast, arbor-pane and arbor-status
// (arbor/mirrors.json). Zero imports.

/**
 * True only on local native Windows (never remote machines and never Windows running
 * under Herdr's WSL mode, where `settings().wsl` is set and `exec` runs inside Linux).
 */
export function isNativeWindows(platform, machine = null, wsl = false) {
  return platform === "windows" && !machine && !wsl;
}

/** Epoch ms from epoch seconds / ms or an ISO-ish string (SQLite's `YYYY-MM-DD hh:mm:ss.nnn…`); 0 when unknown. */
export function parseTimestampMs(raw) {
  if (Number.isFinite(raw)) return raw > 0 && raw < 1e12 ? raw * 1000 : raw;
  if (typeof raw === "string" && raw.trim()) {
    const normalizedIso = raw
      .trim()
      .replace(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/, "$1T$2")
      .replace(/(\.\d{3})\d+/, "$1");
    const ms = Date.parse(normalizedIso);
    if (Number.isFinite(ms)) return ms;
  }
  return 0;
}
