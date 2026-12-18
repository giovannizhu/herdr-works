// Pure GPUI-free Session Telemetry probe adapters & parsers (ADR 0004).
// Three Telemetry Hub probe adapters: `session` (event-driven 256 KiB transcript tail reads for
// every agent whose Agent Transcript Adapter reads telemetry, with bounded unbound retries),
// `session-proc` (5s foreground process CPU/RSS sampling) and `session-clock` (1s Turn & Elapsed tick). The hub owns
// their demand gate, visibility pause, timers, versioning and flush.
// Mirrored identically in arbor-pane/core/session-collector.js and arbor-status/core/session-collector.js.

import { agentTranscriptAdapter, normalizeAgentKey } from "./agent-transcripts.js";
import { isNativeWindows } from "./platform-time.js";
import { isAnyChipPlaced } from "./canopy-schema.js";

export const SESSION_TAIL_BYTES = 262_144;
export const SESSION_PROC_POLL_MS = 5_000;
export const SESSION_ELAPSED_TICK_MS = 1_000;
export const SESSION_EXEC_TIMEOUT_MS = 5_000;
export const UNBOUND_RETRY_MS = 5_000;
export const MAX_UNBOUND_RETRIES = 3;
export const SESSION_PROBE_VERSION = 5;

export function parsePsCpuRssOutput(stdout, fallbackPid = null) {
  const results = new Map();
  if (typeof stdout !== "string" || !stdout.trim()) return results;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = line.split(/\s+/);
    let pid = null;
    let cpuStr = null;
    let rssStr = null;
    if (cols.length >= 3) {
      pid = Number(cols[0]);
      cpuStr = cols[1];
      rssStr = cols[2];
    } else if (cols.length === 2 && Number.isFinite(fallbackPid) && fallbackPid > 0) {
      pid = fallbackPid;
      cpuStr = cols[0];
      rssStr = cols[1];
    } else {
      continue;
    }
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const cpu = Number(String(cpuStr).replace(",", "."));
    const rss = Number(rssStr);
    if (!Number.isFinite(cpu) || cpu < 0 || !Number.isFinite(rss) || rss < 0) continue;
    results.set(pid, { procCpuPct: cpu, procRssKb: Math.round(rss) });
  }

  return results;
}

export function buildWindowsProcPsCommand(pidList = []) {
  const ids = [...new Set((Array.isArray(pidList) ? pidList : []).filter((p) => Number.isInteger(p) && p > 0))];
  if (ids.length === 0) return "";
  return `@(Get-Process -Id ${ids.join(",")} -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ pid = $_.Id; cpuSec = $_.CPU; rssBytes = $_.WorkingSet64 } }) | ConvertTo-Json -Compress`;
}

export function parseWindowsProcOutput(stdout, prevSamples = null, nowMs = Date.now(), machineKey = "local") {
  const results = new Map();
  if (typeof stdout !== "string" || !stdout.trim()) return results;
  let parsed;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return results;
  }
  const rows = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" ? [parsed] : [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const pid = Number(row.pid);
    if (!Number.isInteger(pid) || pid <= 0) continue;

    const metrics = {};
    const rssBytes = Number(row.rssBytes);
    if (row.rssBytes !== null && row.rssBytes !== undefined && Number.isFinite(rssBytes) && rssBytes >= 0) {
      metrics.procRssKb = Math.round(rssBytes / 1024);
    }

    const directCpuPct = Number(row.cpuPct);
    if (row.cpuPct !== null && row.cpuPct !== undefined && Number.isFinite(directCpuPct) && directCpuPct >= 0) {
      metrics.procCpuPct = Math.round(directCpuPct * 10) / 10;
    } else {
      const cpuSec = Number(row.cpuSec);
      if (row.cpuSec !== null && row.cpuSec !== undefined && Number.isFinite(cpuSec) && cpuSec >= 0) {
        const sampleKey = `${machineKey ?? "local"}:${pid}`;
        const prev = prevSamples instanceof Map ? prevSamples.get(sampleKey) : null;
        if (prev && Number.isFinite(nowMs) && nowMs > prev.timestampMs && cpuSec >= prev.cpuSec) {
          const dtSec = (nowMs - prev.timestampMs) / 1000;
          if (dtSec > 0) {
            metrics.procCpuPct = Math.round(((cpuSec - prev.cpuSec) / dtSec) * 1000) / 10;
          }
        }
        if (prevSamples instanceof Map && Number.isFinite(nowMs)) {
          prevSamples.set(sampleKey, { cpuSec, timestampMs: nowMs });
        }
      }
    }

    if ("procRssKb" in metrics || "procCpuPct" in metrics) {
      results.set(pid, metrics);
    }
  }
  return results;
}

export function isTurnTimeTickNeeded({ canopy = null, spaces = [], panes = [], focused = null } = {}) {
  const paneHasChip = isAnyChipPlaced(canopy, ["pane.turn_time"], "paneHeader");
  const statusHasChip = isAnyChipPlaced(canopy, ["pane.turn_time"], "statusBar");
  if (!paneHasChip && !statusHasChip) return false;

  const spaceList = Array.isArray(spaces) ? spaces : [];
  const paneList = Array.isArray(panes) ? panes : [];
  const tabById = new Map();
  for (const sp of spaceList) {
    for (const tb of sp?.tabs ?? []) {
      if (tb?.id) tabById.set(tb.id, tb);
    }
  }

  if (paneHasChip) {
    const activeSpace = spaceList.find((s) => s?.active) ?? spaceList[0] ?? null;
    const activeTabs = new Set();
    if (activeSpace) {
      const explicitActive = (activeSpace.tabs ?? []).filter((tb) => tb?.active);
      const visibleTabs = explicitActive.length > 0 ? explicitActive : (activeSpace.tabs ?? []);
      for (const tb of visibleTabs) {
        if (tb?.id) activeTabs.add(tb.id);
      }
    }
    for (const p of paneList) {
      if (!p || p.status !== "working") continue;
      if (activeTabs.size > 0 && !activeTabs.has(p.tab)) continue;
      const tb = tabById.get(p.tab);
      if (Number.isFinite(tb?.working_since)) return true;
    }
  }

  if (statusHasChip) {
    const focusedPane =
      (focused?.pane ? paneList.find((p) => p?.pane === focused.pane) : null) ??
      paneList.find((p) => p?.focused) ??
      null;
    if (focusedPane?.status === "working") {
      const tb = tabById.get(focusedPane.tab);
      if (Number.isFinite(tb?.working_since)) return true;
    }
  }

  return false;
}

/** Program key of a pane / terminal: "" for plain shells, else the Agent Transcript Adapter key. */
export function normalizeProgramKey(rawProgram, rawApp = null) {
  if (rawProgram && typeof rawProgram === "object" && rawProgram.shell === true) {
    return "";
  }
  return normalizeAgentKey(rawProgram, rawApp);
}

function escapePowerShellSingleQuotes(str) {
  return String(str ?? "").replace(/'/g, "''");
}

function resolveMachineForPane(pane, space, address) {
  if (space && "machine" in space) {
    return space.machine ?? null;
  }
  if (typeof address === "string" && address.includes("/")) {
    return address.split("/")[0] || null;
  }
  return null;
}

function buildMachineLayoutMap(machines) {
  const map = new Map();
  if (!Array.isArray(machines)) return map;
  for (const m of machines) {
    if (!m || typeof m !== "object") continue;
    map.set(m.name ?? null, m.layout ?? "ready");
  }
  return map;
}

function isMachineReady(machineLayoutMap, machine) {
  if (machine === null || machine === undefined) return true;
  if (!machineLayoutMap.has(machine)) return true;
  return machineLayoutMap.get(machine) === "ready";
}

const NO_EXEC_RESULT = Object.freeze({ code: -1, stdout: "", stderr: "" });
const CLEARED_TRANSCRIPT_TELEMETRY = Object.freeze({
  model: null,
  effort: null,
  contextPct: null,
  totalTokens: null,
  costUsd: null,
  accountId: null,
});

/** Host I/O over one probe call's ports; `hcCache` remembers `hc get` process details by address. */
function sessionIo(ports, hcCache) {
  const execFn = typeof ports?.exec === "function" ? ports.exec : null;
  const hcFn = typeof ports?.hc === "function" ? ports.hc : null;
  const readTextFileFn = typeof ports?.readTextFile === "function" ? ports.readTextFile : null;
  const readdirFn = typeof ports?.readdir === "function" ? ports.readdir : null;
  const settingsFn = typeof ports?.settings === "function" ? ports.settings : null;

  async function exec(cmd, args, opts) {
    if (!execFn) return NO_EXEC_RESULT;
    try {
      const res = await execFn(cmd, args, opts);
      return res && typeof res === "object" ? res : NO_EXEC_RESULT;
    } catch {
      return NO_EXEC_RESULT;
    }
  }

  async function readTextFile(filePath, opts) {
    if (!readTextFileFn || !filePath) return null;
    try {
      return opts !== undefined ? await readTextFileFn(filePath, opts) : await readTextFileFn(filePath, { on: null });
    } catch {
      return null;
    }
  }

  async function readdir(dirPath, opts) {
    if (!readdirFn || !dirPath) return [];
    try {
      return opts !== undefined ? await readdirFn(dirPath, opts) : await readdirFn(dirPath);
    } catch {
      return [];
    }
  }

  async function hcGet(address) {
    if (!hcFn || !address) return null;
    try {
      const res = await hcFn(["get", address, "--json"]);
      if (res?.code !== 0 || typeof res.stdout !== "string" || !res.stdout.trim()) return null;
      const parsed = JSON.parse(res.stdout);
      if (!parsed || typeof parsed !== "object") return null;
      const rawFg = parsed?.foreground?.pid;
      const rawPid = parsed?.pid;
      const fgPid = Number.isInteger(rawFg) && rawFg > 0 ? rawFg : (Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null);
      const info = {
        fgPid,
        pid: Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null,
        argv: Array.isArray(parsed?.argv) ? parsed.argv : null,
        fgArgv: Array.isArray(parsed?.foreground?.argv) ? parsed.foreground.argv : null,
        cwd: parsed?.foreground?.cwd || parsed?.cwd || null,
      };
      hcCache.set(address, info);
      return info;
    } catch {
      return null;
    }
  }

  return {
    exec,
    readTextFile,
    ...(readdirFn ? { readdir } : {}),
    settings: settingsFn,
    isWsl: (state) => Boolean(state?.wsl ?? settingsFn?.()?.wsl),

    async resolveProcessDetails(target) {
      if (target.fgPid) return target;
      const cached = hcCache.get(target.address);
      const info = cached?.fgPid ? cached : await hcGet(target.address);
      if (!info) return target;
      return {
        ...target,
        fgPid: info.fgPid ?? target.fgPid,
        terminal: {
          ...(target.terminal ?? {}),
          pid: target.terminal?.pid ?? info.pid,
          argv: target.terminal?.argv ?? info.argv,
          cwd: target.terminal?.cwd ?? info.cwd,
          foreground: {
            ...(target.terminal?.foreground ?? {}),
            pid: target.terminal?.foreground?.pid ?? info.fgPid,
            argv: target.terminal?.foreground?.argv ?? info.fgArgv,
            cwd: target.terminal?.foreground?.cwd ?? info.cwd,
          },
        },
      };
    },
  };
}

/** One entry per live terminal pane in the runtime state, with its machine and program key. */
function buildSessionTargets(state) {
  const spaces = Array.isArray(state?.spaces) ? state.spaces : [];
  const panes = Array.isArray(state?.panes) ? state.panes : [];
  const terminals = Array.isArray(state?.terminals) ? state.terminals : [];
  const machineLayoutMap = buildMachineLayoutMap(state?.machines);

  const spaceByTabId = new Map();
  for (const sp of spaces) {
    for (const tb of sp?.tabs ?? []) {
      if (tb?.id) spaceByTabId.set(tb.id, sp);
    }
  }
  const termByAddress = new Map();
  for (const tm of terminals) {
    if (tm?.address) termByAddress.set(tm.address, tm);
  }

  const targets = [];
  const seen = new Set();

  for (const pane of panes) {
    const address = pane?.terminal;
    if (!address || seen.has(address)) continue;
    seen.add(address);
    const terminal = termByAddress.get(address) ?? null;
    const space = pane?.tab ? (spaceByTabId.get(pane.tab) ?? null) : null;
    const machine = resolveMachineForPane(pane, space, address);
    const programKey = normalizeProgramKey(
      pane?.program ?? terminal?.program,
      pane?.app ?? terminal?.report?.app ?? terminal?.status?.app ?? null,
    );
    const rawPid = terminal?.foreground?.pid ?? terminal?.pid ?? null;
    const fgPid = Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null;
    const turn = terminal?.report?.turn ?? terminal?.turn ?? null;
    const status = pane?.status ?? terminal?.status ?? null;
    targets.push({
      address,
      pane,
      terminal,
      space,
      machine,
      machineReady: isMachineReady(machineLayoutMap, machine),
      programKey,
      fgPid,
      turn,
      status,
    });
  }

  return targets;
}

// The Agent Transcript Adapter of a program when it reads telemetry from a transcript tail, else null.
function telemetryAdapter(programKey) {
  const adapter = agentTranscriptAdapter(programKey);
  return typeof adapter?.readTelemetry === "function" ? adapter : null;
}

function transcriptSig(target) {
  return `${target.programKey}|${target.turn ?? ""}|${target.status ?? ""}`;
}

/**
 * `session` probe adapter: binds each live agent terminal whose Agent Transcript Adapter reads
 * telemetry to its transcript
 * and publishes Tier-2 telemetry (model, effort, context, tokens, cost). A terminal is re-read
 * only when its turn or status changes; a terminal whose transcript is not written yet is
 * retried at most MAX_UNBOUND_RETRIES times, UNBOUND_RETRY_MS apart (its timer cadence).
 */
export function createSessionProbe() {
  const lastTranscriptSig = new Map(); // address -> "programKey|turn|status"
  const unboundRetries = new Map(); // address -> { sig, attempts, lastAttemptAt }
  const inFlightTranscripts = new Set(); // address
  const pendingRescan = new Set(); // address
  const hcTermDetails = new Map(); // address -> { fgPid, pid, argv, fgArgv, cwd }
  let latestState = null;

  async function readBoundedTailLocal(io, filePath, platform, wsl) {
    if (!filePath) return null;
    if (isNativeWindows(platform, null, wsl)) {
      const escaped = escapePowerShellSingleQuotes(filePath);
      const res = await io.exec(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `if (Test-Path -LiteralPath '${escaped}') { Get-Content -LiteralPath '${escaped}' -Tail 120 -Encoding UTF8 }`,
        ],
        { timeout: SESSION_EXEC_TIMEOUT_MS },
      );
      return res.code === 0 && typeof res.stdout === "string" && res.stdout.trim() ? res.stdout : null;
    }
    const res = await io.exec("tail", ["-c", String(SESSION_TAIL_BYTES), filePath], { timeout: SESSION_EXEC_TIMEOUT_MS });
    return res.code === 0 && typeof res.stdout === "string" && res.stdout.trim() ? res.stdout : null;
  }

  async function readBoundedTailRemote(io, filePath, machine) {
    const res = await io.exec(
      "sh",
      ["-c", '[ -f "$1" ] && tail -c "$2" "$1"', "arbor-session-tail", filePath, String(SESSION_TAIL_BYTES)],
      { on: machine, timeout: SESSION_EXEC_TIMEOUT_MS },
    );
    return res.code === 0 && typeof res.stdout === "string" && res.stdout.trim() ? res.stdout : null;
  }

  /**
   * Telemetry of a live agent: its Agent Transcript Adapter locates the conversation (process
   * registry / presence lock, explicit argv id, else the folder's newest matching conversation
   * when the adapter can guess), then the adapter reads telemetry from a bounded tail of that transcript.
   * Returns `{ metrics, accountId }` (`metrics` null while the transcript is unread), or null when
   * the agent's adapter reads no telemetry.
   */
  async function readAgentTelemetry(io, target, state) {
    const { programKey, machine, fgPid, terminal, pane, space } = target;
    const adapter = telemetryAdapter(programKey);
    if (!adapter) return null;
    const platform = state?.platform ?? "macos";
    const wsl = io.isWsl(state);
    const transcriptHost = {
      exec: (cmd, args, opts) => io.exec(cmd, args, opts),
      readTextFile: (filePath, opts) => io.readTextFile(filePath, opts),
      ...(io.readdir ? { readdir: (dirPath, opts) => io.readdir(dirPath, opts) } : {}),
      ...(io.settings ? { settings: () => io.settings() } : {}),
    };
    const explicitId =
      adapter.argvConversationId(terminal?.foreground?.argv) ?? adapter.argvConversationId(terminal?.argv) ?? null;
    const cwd = terminal?.foreground?.cwd || terminal?.cwd || pane?.cwd || space?.folder || "";
    const located = await adapter.locate(transcriptHost, {
      machine,
      platform,
      wsl,
      home: state?.home ?? "",
      pid: fgPid,
      cwd,
      explicitId,
      guessByFolder: true,
      titles: [pane?.title, pane?.name, terminal?.title, terminal?.name],
    });
    // The Account whose session registry holds the process (Account Bridge reads it for the badge).
    // It is known before the transcript exists, which Claude writes only after the first prompt.
    const accountId = located?.accountId ?? null;
    if (!located?.path) return { metrics: null, accountId };
    const tailText =
      machine === null
        ? await readBoundedTailLocal(io, located.path, platform, wsl)
        : await readBoundedTailRemote(io, located.path, machine);
    const metrics = tailText ? adapter.readTelemetry(tailText) : null;
    return { metrics: metrics ? { ...metrics, accountId } : null, accountId };
  }

  async function scanTranscript(ctx, io, target, state) {
    const { address } = target;
    if (inFlightTranscripts.has(address)) {
      pendingRescan.add(address);
      return;
    }
    inFlightTranscripts.add(address);
    let rescan = null;
    try {
      const resolved = await io.resolveProcessDetails(target);
      if (!ctx.isCurrent()) return;
      const telemetry = await readAgentTelemetry(io, resolved, state);
      if (!ctx.isCurrent()) return;
      const metrics = telemetry?.metrics ?? null;
      if (metrics) {
        unboundRetries.delete(address);
        ctx.publish.agent(address, metrics);
      } else {
        // Still unbound (retried below), but its Account can show already.
        if (telemetry?.accountId) ctx.publish.agent(address, { accountId: telemetry.accountId });
        const sig = transcriptSig(target);
        const prev = unboundRetries.get(address);
        const attempts = prev && prev.sig === sig ? prev.attempts + 1 : 1;
        unboundRetries.set(address, { sig, attempts, lastAttemptAt: ctx.ports?.now?.() ?? Date.now() });
      }
    } finally {
      inFlightTranscripts.delete(address);
      if (pendingRescan.delete(address) && ctx.isCurrent() && latestState) {
        const refreshed = buildSessionTargets(latestState).find((t) => t.address === address);
        if (refreshed?.machineReady && telemetryAdapter(refreshed.programKey)) {
          lastTranscriptSig.set(address, transcriptSig(refreshed));
          rescan = { target: refreshed, state: latestState };
        }
      }
    }
    if (rescan) await scanTranscript(ctx, io, rescan.target, rescan.state);
  }

  return {
    id: "session",
    version: SESSION_PROBE_VERSION,
    cadenceMs: UNBOUND_RETRY_MS,

    async probe(ctx) {
      const { state, ports } = ctx;
      latestState = state;
      const io = sessionIo(ports, hcTermDetails);
      const targets = buildSessionTargets(state);
      const liveAddresses = new Set(targets.map((t) => t.address));
      for (const knownAddr of [...lastTranscriptSig.keys()]) {
        if (!liveAddresses.has(knownAddr)) {
          lastTranscriptSig.delete(knownAddr);
          unboundRetries.delete(knownAddr);
          pendingRescan.delete(knownAddr);
          hcTermDetails.delete(knownAddr);
        }
      }

      const nowMs = typeof ports?.now === "function" ? ports.now() : Date.now();
      const scans = [];
      for (const target of targets) {
        if (!telemetryAdapter(target.programKey)) {
          // The agent exited to a shell, or its adapter reads no telemetry: clear its Tier-2 telemetry.
          if (lastTranscriptSig.delete(target.address)) {
            unboundRetries.delete(target.address);
            ctx.publish.agent(target.address, CLEARED_TRANSCRIPT_TELEMETRY);
          }
          continue;
        }
        if (!target.machineReady) continue;

        const sig = transcriptSig(target);
        const retryInfo = unboundRetries.get(target.address);
        const canRetryUnbound =
          retryInfo &&
          retryInfo.sig === sig &&
          retryInfo.attempts < MAX_UNBOUND_RETRIES &&
          nowMs - retryInfo.lastAttemptAt >= UNBOUND_RETRY_MS;
        if (lastTranscriptSig.get(target.address) !== sig || canRetryUnbound) {
          lastTranscriptSig.set(target.address, sig);
          if (retryInfo && retryInfo.sig !== sig) unboundRetries.delete(target.address);
          scans.push(scanTranscript(ctx, io, target, state));
        }
      }
      await Promise.allSettled(scans);
    },
  };
}

/**
 * `session-proc` probe adapter: samples foreground process CPU % and RSS of every live terminal
 * on ready machines, coalesced into one `ps` (or PowerShell `Get-Process`) call per machine.
 * Timer ticks always sample; a reconcile samples only when the last sample is a cadence old.
 */
export function createSessionProcProbe() {
  const prevWinProcCpu = new Map(); // "<machine>:<pid>" -> { cpuSec, timestampMs }
  const hcTermDetails = new Map();
  let sampling = false;
  let lastSampleAt = -Infinity;

  return {
    id: "session-proc",
    version: SESSION_PROBE_VERSION,
    cadenceMs: SESSION_PROC_POLL_MS,

    async probe(ctx) {
      const { state, ports, reason } = ctx;
      if (sampling) return;
      const nowMs = typeof ports?.now === "function" ? ports.now() : Date.now();
      if (reason === "reconcile" && nowMs - lastSampleAt < SESSION_PROC_POLL_MS) return;
      const readyTargets = buildSessionTargets(state).filter((t) => t.machineReady);
      if (readyTargets.length === 0) return;

      sampling = true;
      lastSampleAt = nowMs;
      const io = sessionIo(ports, hcTermDetails);
      try {
        const byMachine = new Map();
        for (const rawTarget of readyTargets) {
          if (!ctx.isCurrent()) return;
          const target = await io.resolveProcessDetails(rawTarget);
          if (!target.fgPid) continue;
          const list = byMachine.get(target.machine) ?? [];
          list.push(target);
          byMachine.set(target.machine, list);
        }
        for (const [machine, group] of byMachine.entries()) {
          if (!ctx.isCurrent()) return;
          const pidList = [...new Set(group.map((g) => g.fgPid))];
          if (pidList.length === 0) continue;

          const isWindowsHost =
            machine === null
              ? isNativeWindows(state.platform, null, io.isWsl(state))
              : ctx.snapshot()?.machines?.[machine]?.platform === "windows";
          const execOpts = {
            ...(machine !== null ? { on: machine } : {}),
            timeout: SESSION_EXEC_TIMEOUT_MS,
          };

          let parsedMap;
          if (isWindowsHost) {
            const psCmd = buildWindowsProcPsCommand(pidList);
            if (!psCmd) continue;
            const res = await io.exec("powershell", ["-NoProfile", "-Command", psCmd], execOpts);
            if (res.code !== 0 || typeof res.stdout !== "string") continue;
            const sampledAt = typeof ports?.now === "function" ? ports.now() : Date.now();
            parsedMap = parseWindowsProcOutput(res.stdout, prevWinProcCpu, sampledAt, machine ?? "local");
          } else {
            const res = await io.exec("ps", ["-p", pidList.join(","), "-o", "pid=,%cpu=,rss="], execOpts);
            if (res.code !== 0 || typeof res.stdout !== "string") continue;
            parsedMap = parsePsCpuRssOutput(res.stdout, pidList.length === 1 ? pidList[0] : null);
          }

          for (const item of group) {
            const procMetrics = parsedMap.get(item.fgPid);
            if (procMetrics) ctx.publish.agent(item.address, procMetrics);
          }
        }
      } finally {
        sampling = false;
      }
    },
  };
}

/**
 * `session-clock` probe adapter: ticks the Turn & Elapsed chip once a second, only while a placed
 * `pane.turn_time` chip tracks a working Session. A reconcile never ticks (it runs inside a frame).
 */
export function createSessionClockProbe() {
  return {
    id: "session-clock",
    version: SESSION_PROBE_VERSION,
    cadenceMs: SESSION_ELAPSED_TICK_MS,

    hasWork: (state) =>
      isTurnTimeTickNeeded({
        canopy: state?.canopy,
        spaces: state?.spaces,
        panes: state?.panes,
        focused: state?.focused,
      }),

    probe(ctx) {
      if (ctx.reason === "timer") ctx.notify();
      return null;
    },
  };
}
