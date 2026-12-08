// Pure GPUI-free multi-OS Machine Collector for Arbor Canopy (ADR 0004).
// Collects per-host hardware telemetry (CPU %, RAM/Swap, Disk Free, Network Up/Down)
// across Linux (/proc), macOS (ps/sysctl/vm_stat/netstat), and Windows (coalesced PowerShell).
// It is a Telemetry Hub probe adapter: the hub decides when it runs (demand gate, visibility,
// timer), and the adapter keeps only its per-platform sample cadences.
// Mirrored identically in arbor-pane/core/machine-collector.js and
// arbor-status/core/machine-collector.js.

export const MACHINE_COLLECTOR_VERSION = 3;
export const MACHINE_TICK_MS = 1000;
export const MACHINE_PROBE_TIMEOUT_MS = 5000;
export const UNIX_SAMPLE_CADENCE_MS = 4000;
export const WINDOWS_SAMPLE_CADENCE_MS = 10000;
export const DISK_SAMPLE_CADENCE_MS = 30000;

export const WINDOWS_TELEMETRY_PS_SCRIPT = [
  "$os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue;",
  "$cpu = (Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Measure-Object -Property LoadPercentage -Average).Average;",
  "$drv = Get-PSDrive -Name C -ErrorAction SilentlyContinue;",
  "$net = Get-NetAdapterStatistics -ErrorAction SilentlyContinue;",
  "$rx = ($net | Measure-Object -Property ReceivedBytes -Sum).Sum;",
  "$tx = ($net | Measure-Object -Property SentBytes -Sum).Sum;",
  "[pscustomobject]@{",
  "  os = [Environment]::OSVersion.VersionString;",
  "  cpuPct = $cpu;",
  "  memTotalKb = $os.TotalVisibleMemorySize;",
  "  memFreeKb = $os.FreePhysicalMemory;",
  "  swapTotalKb = $os.SizeStoredInPagingFiles;",
  "  swapFreeKb = $os.FreeSpaceInPagingFiles;",
  "  diskFreeBytes = if ($drv) { $drv.Free } else { $null };",
  "  diskTotalBytes = if ($drv) { $drv.Used + $drv.Free } else { $null };",
  "  netRxBytes = $rx;",
  "  netTxBytes = $tx",
  "} | ConvertTo-Json -Compress",
].join(" ");

export function formatOsLabel(raw = "") {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^microsoft\s+windows/i.test(trimmed) || /^windows/i.test(trimmed)) {
    return "Windows";
  }
  const parts = trimmed.split(/\s+/);
  const kernel = parts[0];
  const arch = parts[1] ?? "";
  if (/^darwin$/i.test(kernel)) {
    return arch ? `macOS ${arch}` : "macOS";
  }
  if (/^linux$/i.test(kernel)) {
    return arch ? `Linux ${arch}` : "Linux";
  }
  return arch ? `${kernel} ${arch}` : kernel;
}

export function parseLinuxProcStat(text = "") {
  if (typeof text !== "string" || !text.trim()) return null;
  const lines = text.split(/\r?\n/);
  const cpuLine = lines.find((line) => /^cpu\s+/.test(line.trim()));
  if (!cpuLine) return null;
  const parts = cpuLine.trim().split(/\s+/).slice(1).map(Number);
  if (parts.length < 4 || parts.slice(0, 4).some((n) => !Number.isFinite(n) || n < 0)) {
    return null;
  }
  const user = parts[0] || 0;
  const nice = parts[1] || 0;
  const system = parts[2] || 0;
  const idle = parts[3] || 0;
  const iowait = Number.isFinite(parts[4]) && parts[4] >= 0 ? parts[4] : 0;
  const irq = Number.isFinite(parts[5]) && parts[5] >= 0 ? parts[5] : 0;
  const softirq = Number.isFinite(parts[6]) && parts[6] >= 0 ? parts[6] : 0;
  const steal = Number.isFinite(parts[7]) && parts[7] >= 0 ? parts[7] : 0;

  const total = user + nice + system + idle + iowait + irq + softirq + steal;
  return { total, idle: idle + iowait };
}

export function computeLinuxCpuDelta(prev, next) {
  if (!prev || !next) return null;
  const dTotal = next.total - prev.total;
  const dIdle = next.idle - prev.idle;
  if (!Number.isFinite(dTotal) || !Number.isFinite(dIdle) || dTotal <= 0) return null;
  const busy = Math.max(0, Math.min(dTotal, dTotal - dIdle));
  return Math.max(0, Math.min(100, (busy / dTotal) * 100));
}

export function parseLinuxMeminfo(text = "") {
  if (typeof text !== "string" || !text.trim()) return null;
  const fields = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_()]+):\s+(\d+)/);
    if (!m) continue;
    fields.set(m[1], Number(m[2]));
  }
  const memTotalKb = fields.get("MemTotal");
  if (!Number.isFinite(memTotalKb) || memTotalKb <= 0) return null;

  let memUsedKb;
  if (fields.has("MemAvailable")) {
    memUsedKb = Math.max(0, memTotalKb - fields.get("MemAvailable"));
  } else {
    const free = fields.get("MemFree") ?? 0;
    const buffers = fields.get("Buffers") ?? 0;
    const cached = fields.get("Cached") ?? 0;
    memUsedKb = Math.max(0, memTotalKb - free - buffers - cached);
  }

  const swapTotalKb = fields.get("SwapTotal") ?? 0;
  const swapFreeKb = fields.get("SwapFree") ?? swapTotalKb;
  const swapUsedKb = Math.max(0, swapTotalKb - swapFreeKb);

  return {
    memTotalBytes: memTotalKb * 1024,
    memUsedBytes: Math.min(memTotalKb * 1024, memUsedKb * 1024),
    swapTotalBytes: swapTotalKb * 1024,
    swapUsedBytes: Math.min(swapTotalKb * 1024, swapUsedKb * 1024),
  };
}

export function parseLinuxNetDev(text = "") {
  if (typeof text !== "string" || !text.trim()) return null;
  let rxBytes = 0;
  let txBytes = 0;
  let count = 0;

  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const iface = line.slice(0, idx).trim();
    if (!iface || iface === "lo") continue;
    const cols = line.slice(idx + 1).trim().split(/\s+/);
    if (cols.length < 9) continue;
    const rx = Number(cols[0]);
    const tx = Number(cols[8]);
    if (!Number.isFinite(rx) || !Number.isFinite(tx) || rx < 0 || tx < 0) continue;
    rxBytes += rx;
    txBytes += tx;
    count += 1;
  }

  return count > 0 ? { rxBytes, txBytes } : null;
}

export function computeNetRateDelta(prev, next) {
  if (!prev || !next) {
    return { netUpBps: null, netDownBps: null };
  }
  const dtSec = (next.timestampMs - prev.timestampMs) / 1000;
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return { netUpBps: null, netDownBps: null };
  }
  const dTx = next.txBytes - prev.txBytes;
  const dRx = next.rxBytes - prev.rxBytes;
  return {
    netUpBps: Number.isFinite(dTx) && dTx >= 0 ? dTx / dtSec : null,
    netDownBps: Number.isFinite(dRx) && dRx >= 0 ? dRx / dtSec : null,
  };
}

export function parseDfPk(text = "") {
  if (typeof text !== "string" || !text.trim()) return null;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;

  // Search data lines (skipping header) for the numeric 1024-blocks / Used / Available / Capacity% sequence
  for (let i = lines.length - 1; i >= 1; i -= 1) {
    const tokens = lines[i].split(/\s+/);
    const capIdx = tokens.findIndex((tok) => /^\d+%$/.test(tok));
    if (capIdx >= 3) {
      const totalKb = Number(tokens[capIdx - 3]);
      const availKb = Number(tokens[capIdx - 1]);
      if (Number.isFinite(totalKb) && totalKb > 0 && Number.isFinite(availKb) && availKb >= 0) {
        return {
          diskTotalBytes: totalKb * 1024,
          diskFreeBytes: availKb * 1024,
        };
      }
    }
  }
  return null;
}

export function parseMacCpu(psStdout = "", logicalCpuStdout = "") {
  const cores = parseInt(String(logicalCpuStdout ?? "").trim(), 10);
  if (!Number.isFinite(cores) || cores <= 0) return null;
  if (typeof psStdout !== "string" || !psStdout.trim()) return null;

  let sum = 0;
  let found = 0;
  for (const rawLine of psStdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^%?cpu$/i.test(trimmed)) continue;
    const val = Number(trimmed.replace(",", "."));
    if (!Number.isFinite(val) || val < 0) continue;
    sum += val;
    found += 1;
  }
  if (found === 0) return null;
  return Math.max(0, Math.min(100, sum / cores));
}

function parseSizedBytes(rawValue, unit) {
  const n = Number(rawValue);
  if (!Number.isFinite(n) || n < 0) return null;
  const u = String(unit ?? "").toUpperCase();
  if (u === "T") return Math.round(n * 1024 ** 4);
  if (u === "G") return Math.round(n * 1024 ** 3);
  if (u === "M") return Math.round(n * 1024 ** 2);
  if (u === "K") return Math.round(n * 1024);
  return Math.round(n);
}

export function parseMacMemory(memsizeStdout = "", vmStatStdout = "", swapUsageStdout = "") {
  const memTotalBytes = Number(String(memsizeStdout ?? "").trim());
  if (!Number.isFinite(memTotalBytes) || memTotalBytes <= 0) return null;
  if (typeof vmStatStdout !== "string" || !vmStatStdout.trim()) return null;

  const pageSizeMatch = vmStatStdout.match(/page size of (\d+) bytes/i);
  const pageSize = pageSizeMatch ? Number(pageSizeMatch[1]) : 4096;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;

  const readPages = (label) => {
    const re = new RegExp(`${label}:\\s+(\\d+)`, "i");
    const m = vmStatStdout.match(re);
    return m ? Number(m[1]) : null;
  };

  const active = readPages("Pages active");
  const wired = readPages("Pages wired down");
  const compressor = readPages("Pages occupied by compressor") ?? 0;
  if (!Number.isFinite(active) || !Number.isFinite(wired)) return null;

  const memUsedBytes = Math.min(
    memTotalBytes,
    Math.max(0, (active + wired + compressor) * pageSize),
  );

  let swapTotalBytes = null;
  let swapUsedBytes = null;
  if (typeof swapUsageStdout === "string" && swapUsageStdout.trim()) {
    const totalMatch = swapUsageStdout.match(/total\s*=\s*([0-9.]+)([KMGTB]?)/i);
    const usedMatch = swapUsageStdout.match(/used\s*=\s*([0-9.]+)([KMGTB]?)/i);
    if (totalMatch && usedMatch) {
      swapTotalBytes = parseSizedBytes(totalMatch[1], totalMatch[2]);
      swapUsedBytes = parseSizedBytes(usedMatch[1], usedMatch[2]);
    }
  }

  return {
    memTotalBytes,
    memUsedBytes,
    swapTotalBytes,
    swapUsedBytes,
  };
}

export function parseMacNetstatIb(stdout = "") {
  if (typeof stdout !== "string" || !stdout.trim()) return null;
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return null;

  const headerTokens = lines[0].trim().split(/\s+/);
  const ibytesIdx = headerTokens.indexOf("Ibytes");
  const obytesIdx = headerTokens.indexOf("Obytes");
  if (ibytesIdx < 0 || obytesIdx < 0) return null;

  const hasAddressCol = headerTokens.includes("Address");
  const seenIfaces = new Set();
  let rxBytes = 0;
  let txBytes = 0;
  let count = 0;

  for (let i = 1; i < lines.length; i += 1) {
    const tokens = lines[i].trim().split(/\s+/);
    if (tokens.length < 8) continue;
    const name = tokens[0];
    const network = tokens[2] ?? "";
    if (!name || /^lo\d*$/i.test(name)) continue;
    if (!network.startsWith("<Link#")) continue;
    if (seenIfaces.has(name)) continue;

    // When Address is omitted on a <Link#> row (e.g. utun0), numeric columns shift left by 1
    const shift = hasAddressCol && tokens.length === headerTokens.length - 1 ? -1 : 0;
    const rx = Number(tokens[ibytesIdx + shift]);
    const tx = Number(tokens[obytesIdx + shift]);
    if (!Number.isFinite(rx) || !Number.isFinite(tx) || rx < 0 || tx < 0) continue;

    seenIfaces.add(name);
    rxBytes += rx;
    txBytes += tx;
    count += 1;
  }

  return count > 0 ? { rxBytes, txBytes } : null;
}

export function parseWindowsTelemetryJson(stdout = "") {
  if (typeof stdout !== "string" || !stdout.trim()) return null;
  let data;
  try {
    data = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;

  const cpuRaw = Number(data.cpuPct);
  const cpuPct =
    data.cpuPct !== null && data.cpuPct !== undefined && Number.isFinite(cpuRaw)
      ? Math.max(0, Math.min(100, cpuRaw))
      : null;

  const memTotalKb = Number(data.memTotalKb);
  const memFreeKb = Number(data.memFreeKb);
  const hasMem = Number.isFinite(memTotalKb) && memTotalKb > 0 && Number.isFinite(memFreeKb) && memFreeKb >= 0;
  const memTotalBytes = hasMem ? memTotalKb * 1024 : null;
  const memUsedBytes = hasMem ? Math.max(0, (memTotalKb - memFreeKb) * 1024) : null;

  const swapTotalKb = Number(data.swapTotalKb);
  const swapFreeKb = Number(data.swapFreeKb);
  const hasSwap =
    data.swapTotalKb !== null &&
    data.swapTotalKb !== undefined &&
    Number.isFinite(swapTotalKb) &&
    swapTotalKb >= 0 &&
    Number.isFinite(swapFreeKb) &&
    swapFreeKb >= 0;
  const swapTotalBytes = hasSwap ? swapTotalKb * 1024 : null;
  const swapUsedBytes = hasSwap ? Math.max(0, (swapTotalKb - swapFreeKb) * 1024) : null;

  const diskFreeRaw = Number(data.diskFreeBytes);
  const diskTotalRaw = Number(data.diskTotalBytes);
  const diskFreeBytes =
    data.diskFreeBytes !== null && data.diskFreeBytes !== undefined && Number.isFinite(diskFreeRaw) && diskFreeRaw >= 0
      ? diskFreeRaw
      : null;
  const diskTotalBytes =
    data.diskTotalBytes !== null && data.diskTotalBytes !== undefined && Number.isFinite(diskTotalRaw) && diskTotalRaw > 0
      ? diskTotalRaw
      : null;

  const netRxRaw = Number(data.netRxBytes);
  const netTxRaw = Number(data.netTxBytes);
  const netRxBytes =
    data.netRxBytes !== null && data.netRxBytes !== undefined && Number.isFinite(netRxRaw) && netRxRaw >= 0
      ? netRxRaw
      : null;
  const netTxBytes =
    data.netTxBytes !== null && data.netTxBytes !== undefined && Number.isFinite(netTxRaw) && netTxRaw >= 0
      ? netTxRaw
      : null;

  return {
    osLabel: formatOsLabel(data.os) ?? "Windows",
    cpuPct,
    memTotalBytes,
    memUsedBytes,
    swapTotalBytes,
    swapUsedBytes,
    diskFreeBytes,
    diskTotalBytes,
    netRxBytes,
    netTxBytes,
  };
}

export function collectActiveMachineTargets(machines = [], spaces = [], home = "") {
  const layoutByMachine = new Map();
  const order = [];
  const seen = new Set();

  const register = (machine, layout) => {
    const m = machine ?? null;
    const key = m ?? "local";
    if (!seen.has(key)) {
      seen.add(key);
      order.push(m);
    }
    if (layout) {
      layoutByMachine.set(key, layout);
    }
  };

  for (const m of Array.isArray(machines) ? machines : []) {
    register(m?.name ?? null, m?.layout ?? "ready");
  }
  for (const sp of Array.isArray(spaces) ? spaces : []) {
    register(sp?.machine ?? null, layoutByMachine.get((sp?.machine ?? null) ?? "local") ?? "ready");
  }
  if (order.length === 0) {
    register(null, "ready");
  }

  // Resolve preferred disk volume folder per machine (active space > first space > home / ".")
  const diskPathByKey = new Map();
  const spaceList = Array.isArray(spaces) ? spaces : [];
  for (const sp of spaceList) {
    if (!sp?.folder || typeof sp.folder !== "string") continue;
    const folder = sp.folder.trim();
    if (!folder || folder.startsWith("~")) continue;
    const key = sp.machine ?? "local";
    if (sp.active || !diskPathByKey.has(key)) {
      diskPathByKey.set(key, folder);
    }
  }

  return order.map((machine) => {
    const key = machine ?? "local";
    const health = layoutByMachine.get(key) ?? "ready";
    const fallbackPath = machine === null ? (home || "/") : ".";
    return {
      machine,
      key,
      health,
      diskPath: diskPathByKey.get(key) ?? fallbackPath,
    };
  });
}

async function safeExec(exec, cmd, args, machine) {
  try {
    const res = await exec(cmd, args, { on: machine, timeout: MACHINE_PROBE_TIMEOUT_MS });
    return res && typeof res === "object" ? res : { code: 1, stdout: "", stderr: "" };
  } catch {
    return { code: 1, stdout: "", stderr: "" };
  }
}

async function safeReadText(readTextFile, filePath, machine) {
  try {
    const text = await readTextFile(filePath, { on: machine });
    return typeof text === "string" ? text : null;
  } catch {
    return null;
  }
}

export function createMachineProbe() {
  // Per-probe-call ports; refreshed on every probe so a moved timer uses the live mod's ports.
  let exec = null;
  let readTextFile = null;
  let localPlatform = "linux";
  const hostStates = new Map();

  const getLocalPlatform = () => localPlatform;

  function getOrCreateHostState(key, machine) {
    let st = hostStates.get(key);
    if (!st) {
      st = {
        key,
        machine,
        platform: machine === null ? (getLocalPlatform() || "linux") : null,
        osLabel: null,
        osProbed: false,
        macLogicalCpu: null,
        macMemsize: null,
        prevProcStat: null,
        prevNet: null,
        lastSampleAt: 0,
        lastDiskAt: 0,
        inFlight: false,
      };
      hostStates.set(key, st);
    }
    return st;
  }

  async function detectHostOs(st) {
    if (st.osProbed && st.platform) return null;
    st.osProbed = true;

    if (st.machine === null) {
      st.platform = getLocalPlatform() || "linux";
      if (st.platform === "linux") {
        const osType = await safeReadText(readTextFile, "/proc/sys/kernel/ostype", null);
        st.osLabel = formatOsLabel(osType) ?? "Linux";
      } else if (st.platform === "macos") {
        const res = await safeExec(exec, "uname", ["-sm"], null);
        st.osLabel = res.code === 0 ? (formatOsLabel(res.stdout) ?? "macOS") : "macOS";
      } else if (st.platform === "windows") {
        st.osLabel = "Windows";
      }
      return null;
    }

    // Remote host detection: zero-spawn Linux check first, then uname -sm, then Windows PowerShell
    const procOs = await safeReadText(readTextFile, "/proc/sys/kernel/ostype", st.machine);
    if (procOs && /linux/i.test(procOs)) {
      st.platform = "linux";
      st.osLabel = formatOsLabel(procOs) ?? "Linux";
      return null;
    }

    const unameRes = await safeExec(exec, "uname", ["-sm"], st.machine);
    if (unameRes.code === 0 && unameRes.stdout.trim()) {
      const out = unameRes.stdout.trim();
      if (/^darwin/i.test(out)) {
        st.platform = "macos";
        st.osLabel = formatOsLabel(out) ?? "macOS";
        return null;
      }
      if (/^linux/i.test(out)) {
        st.platform = "linux";
        st.osLabel = formatOsLabel(out) ?? "Linux";
        return null;
      }
    }

    // Fallback to coalesced Windows PowerShell probe (returns parsed sample directly!)
    const psRes = await safeExec(
      exec,
      "powershell",
      ["-NoProfile", "-Command", WINDOWS_TELEMETRY_PS_SCRIPT],
      st.machine,
    );
    if (psRes.code === 0) {
      const parsed = parseWindowsTelemetryJson(psRes.stdout);
      if (parsed) {
        st.platform = "windows";
        st.osLabel = parsed.osLabel ?? "Windows";
        return parsed;
      }
    }

    // Allow retry on future ticks if remote host temporarily timed out during OS detection
    st.osProbed = false;
    return null;
  }

  async function probeLinux(st, diskPath, sampleTimeMs, needDisk) {
    const [statText, memText, netText, dfRes] = await Promise.all([
      safeReadText(readTextFile, "/proc/stat", st.machine),
      safeReadText(readTextFile, "/proc/meminfo", st.machine),
      safeReadText(readTextFile, "/proc/net/dev", st.machine),
      needDisk ? safeExec(exec, "df", ["-Pk", diskPath], st.machine) : Promise.resolve(null),
    ]);

    const patch = {
      machine: st.machine,
      health: "ready",
      platform: "linux",
      osLabel: st.osLabel ?? "Linux",
      sampledAt: sampleTimeMs,
    };

    const curStat = parseLinuxProcStat(statText);
    if (curStat) {
      patch.cpuPct = computeLinuxCpuDelta(st.prevProcStat, curStat);
      st.prevProcStat = curStat;
    }

    const mem = parseLinuxMeminfo(memText);
    if (mem) {
      patch.memUsedBytes = mem.memUsedBytes;
      patch.memTotalBytes = mem.memTotalBytes;
      patch.swapUsedBytes = mem.swapUsedBytes;
      patch.swapTotalBytes = mem.swapTotalBytes;
    }

    const net = parseLinuxNetDev(netText);
    if (net) {
      const nextNet = { ...net, timestampMs: sampleTimeMs };
      const rates = computeNetRateDelta(st.prevNet, nextNet);
      patch.netUpBps = rates.netUpBps;
      patch.netDownBps = rates.netDownBps;
      st.prevNet = nextNet;
    }

    if (needDisk) {
      st.lastDiskAt = sampleTimeMs;
      if (dfRes && dfRes.code === 0) {
        const disk = parseDfPk(dfRes.stdout);
        if (disk) {
          patch.diskFreeBytes = disk.diskFreeBytes;
          patch.diskTotalBytes = disk.diskTotalBytes;
        }
      }
    }

    return patch;
  }

  async function probeMac(st, diskPath, sampleTimeMs, needDisk) {
    const [coresRes, memsizeRes, psRes, vmStatRes, swapRes, netstatRes, dfRes] = await Promise.all([
      st.macLogicalCpu
        ? Promise.resolve(null)
        : safeExec(exec, "sysctl", ["-n", "hw.logicalcpu"], st.machine),
      st.macMemsize
        ? Promise.resolve(null)
        : safeExec(exec, "sysctl", ["-n", "hw.memsize"], st.machine),
      safeExec(exec, "ps", ["-A", "-o", "%cpu"], st.machine),
      safeExec(exec, "vm_stat", [], st.machine),
      safeExec(exec, "sysctl", ["vm.swapusage"], st.machine),
      safeExec(exec, "netstat", ["-ib"], st.machine),
      needDisk ? safeExec(exec, "df", ["-Pk", diskPath], st.machine) : Promise.resolve(null),
    ]);

    if (coresRes && coresRes.code === 0 && coresRes.stdout.trim()) {
      st.macLogicalCpu = coresRes.stdout.trim();
    }
    if (memsizeRes && memsizeRes.code === 0 && memsizeRes.stdout.trim()) {
      st.macMemsize = memsizeRes.stdout.trim();
    }

    const patch = {
      machine: st.machine,
      health: "ready",
      platform: "macos",
      osLabel: st.osLabel ?? "macOS",
      sampledAt: sampleTimeMs,
    };

    if (psRes.code === 0 && st.macLogicalCpu) {
      patch.cpuPct = parseMacCpu(psRes.stdout, st.macLogicalCpu);
    }

    if (st.macMemsize && vmStatRes.code === 0) {
      const mem = parseMacMemory(
        st.macMemsize,
        vmStatRes.stdout,
        swapRes.code === 0 ? swapRes.stdout : "",
      );
      if (mem) {
        patch.memUsedBytes = mem.memUsedBytes;
        patch.memTotalBytes = mem.memTotalBytes;
        patch.swapUsedBytes = mem.swapUsedBytes;
        patch.swapTotalBytes = mem.swapTotalBytes;
      }
    }

    if (netstatRes.code === 0) {
      const net = parseMacNetstatIb(netstatRes.stdout);
      if (net) {
        const nextNet = { ...net, timestampMs: sampleTimeMs };
        const rates = computeNetRateDelta(st.prevNet, nextNet);
        patch.netUpBps = rates.netUpBps;
        patch.netDownBps = rates.netDownBps;
        st.prevNet = nextNet;
      }
    }

    if (needDisk) {
      st.lastDiskAt = sampleTimeMs;
      if (dfRes && dfRes.code === 0) {
        const disk = parseDfPk(dfRes.stdout);
        if (disk) {
          patch.diskFreeBytes = disk.diskFreeBytes;
          patch.diskTotalBytes = disk.diskTotalBytes;
        }
      }
    }

    return patch;
  }

  function buildWindowsPatch(st, parsed, sampleTimeMs) {
    const patch = {
      machine: st.machine,
      health: "ready",
      platform: "windows",
      osLabel: parsed.osLabel ?? st.osLabel ?? "Windows",
      sampledAt: sampleTimeMs,
    };
    if (parsed.cpuPct !== null) patch.cpuPct = parsed.cpuPct;
    if (parsed.memUsedBytes !== null && parsed.memTotalBytes !== null) {
      patch.memUsedBytes = parsed.memUsedBytes;
      patch.memTotalBytes = parsed.memTotalBytes;
    }
    if (parsed.swapUsedBytes !== null && parsed.swapTotalBytes !== null) {
      patch.swapUsedBytes = parsed.swapUsedBytes;
      patch.swapTotalBytes = parsed.swapTotalBytes;
    }
    if (parsed.diskFreeBytes !== null) {
      patch.diskFreeBytes = parsed.diskFreeBytes;
      if (parsed.diskTotalBytes !== null) patch.diskTotalBytes = parsed.diskTotalBytes;
      st.lastDiskAt = sampleTimeMs;
    }
    if (parsed.netRxBytes !== null && parsed.netTxBytes !== null) {
      const nextNet = {
        rxBytes: parsed.netRxBytes,
        txBytes: parsed.netTxBytes,
        timestampMs: sampleTimeMs,
      };
      const rates = computeNetRateDelta(st.prevNet, nextNet);
      patch.netUpBps = rates.netUpBps;
      patch.netDownBps = rates.netDownBps;
      st.prevNet = nextNet;
    }
    return patch;
  }

  async function probeWindows(st, sampleTimeMs) {
    const psRes = await safeExec(
      exec,
      "powershell",
      ["-NoProfile", "-Command", WINDOWS_TELEMETRY_PS_SCRIPT],
      st.machine,
    );
    if (psRes.code !== 0) return null;
    const parsed = parseWindowsTelemetryJson(psRes.stdout);
    if (!parsed) return null;
    st.osLabel = parsed.osLabel ?? st.osLabel ?? "Windows";
    return buildWindowsPatch(st, parsed, sampleTimeMs);
  }

  async function probeHost(target, st, sampleTimeMs, isCurrent, publish) {
    st.inFlight = true;
    try {
      const initialWinParsed = await detectHostOs(st);
      if (!isCurrent()) return;

      let patch = null;
      if (initialWinParsed) {
        patch = buildWindowsPatch(st, initialWinParsed, sampleTimeMs);
      } else if (st.platform === "linux") {
        const needDisk = st.lastDiskAt === 0 || sampleTimeMs - st.lastDiskAt >= DISK_SAMPLE_CADENCE_MS;
        patch = await probeLinux(st, target.diskPath, sampleTimeMs, needDisk);
      } else if (st.platform === "macos") {
        const needDisk = st.lastDiskAt === 0 || sampleTimeMs - st.lastDiskAt >= DISK_SAMPLE_CADENCE_MS;
        patch = await probeMac(st, target.diskPath, sampleTimeMs, needDisk);
      } else if (st.platform === "windows") {
        patch = await probeWindows(st, sampleTimeMs);
      }

      st.lastSampleAt = sampleTimeMs;
      if (patch && isCurrent()) {
        publish.machine(st.key, patch);
      }
    } finally {
      st.inFlight = false;
    }
  }

  function probe({ state, ports, isCurrent, publish }) {
    exec = ports?.exec;
    readTextFile = ports?.readTextFile;
    localPlatform = state?.platform || "linux";
    const now = typeof ports?.now === "function" ? ports.now : () => Date.now();

    const targets = collectActiveMachineTargets(state?.machines, state?.spaces, state?.home ?? "");
    const activeKeys = new Set(targets.map((t) => t.key));
    for (const key of [...hostStates.keys()]) {
      if (!activeKeys.has(key)) {
        hostStates.delete(key);
      }
    }

    const currentMs = now();
    const launched = [];

    for (const target of targets) {
      const st = getOrCreateHostState(target.key, target.machine);

      if (target.health !== "ready") {
        st.prevProcStat = null;
        st.prevNet = null;
        publish.machine(target.key, {
          machine: target.machine,
          health: target.health,
        });
        continue;
      }

      if (st.inFlight) continue;

      const cadence =
        st.platform === "windows" ? WINDOWS_SAMPLE_CADENCE_MS : UNIX_SAMPLE_CADENCE_MS;
      if (st.lastSampleAt > 0 && currentMs - st.lastSampleAt < cadence) {
        continue;
      }

      launched.push(probeHost(target, st, currentMs, isCurrent, publish));
    }

    return Promise.allSettled(launched);
  }

  return {
    id: "machine",
    version: MACHINE_COLLECTOR_VERSION,
    // The hub ticks every second; each host samples on its own platform cadence.
    cadenceMs: MACHINE_TICK_MS,
    probe,
  };
}
