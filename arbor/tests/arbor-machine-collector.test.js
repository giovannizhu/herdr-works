import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  DISK_SAMPLE_CADENCE_MS,
  MACHINE_COLLECTOR_VERSION,
  MACHINE_PROBE_TIMEOUT_MS,
  MACHINE_TICK_MS,
  UNIX_SAMPLE_CADENCE_MS,
  WINDOWS_SAMPLE_CADENCE_MS,
  WINDOWS_TELEMETRY_PS_SCRIPT,
  computeLinuxCpuDelta,
  computeNetRateDelta,
  createMachineProbe,
  formatOsLabel,
  parseDfPk,
  parseLinuxMeminfo,
  parseLinuxNetDev,
  parseLinuxProcStat,
  parseMacCpu,
  parseMacMemory,
  parseMacNetstatIb,
  parseWindowsTelemetryJson,
} from "../mods/arbor-status/core/machine-collector.js";
import { createMachineProbe as createPaneMachineProbe } from "../mods/arbor-pane/core/machine-collector.js";
import { createTelemetryHub } from "../mods/arbor-status/core/telemetry-hub.js";
import { ACCOUNT_USAGE_POPUP_WIDTH } from "../mods/arbor-status/core/account-usage-summary.js";
import {
  MACHINE_SUMMARY_EDGE_MARGIN_PX,
  MACHINE_SUMMARY_MAX_HEIGHT,
  MACHINE_SUMMARY_MIN_HEIGHT,
  MACHINE_SUMMARY_POPUP_HEIGHT,
  MACHINE_SUMMARY_POPUP_WIDTH,
  MACHINE_SUMMARY_STATUS_GAP_PX,
  STATUS_BAR_HEIGHT_PX,
  computeMachineSummaryAnchor,
  estimateMachineSummaryHeight,
  projectMachineSummary,
  readMachineSummaryViewport,
  resolveHostReadyColor,
  resolveMachineBlockedTarget,
} from "../mods/arbor-status/core/machine-summary.js";
import { projectStatusBarRow } from "../mods/arbor-status/core/telemetry-row.js";

// Machine chips placed on a visible bar, so the hub's demand gate lets the machine probe run.
const MACHINE_CANOPY = {
  paneHeader: { reveal: "always", left: [], right: [] },
  statusBar: { visible: true, left: ["global.cpu_ram", "global.disk", "global.net"], right: [] },
};

// Attaches a machine probe to a fresh Telemetry Hub over host-shaped fake ports. `tick()` is one
// reconcile plus a flush, as a Canopy render does.
function machineRig(host, { scheduler = null } = {}) {
  const view = { visible: true };
  const hub = createTelemetryHub();
  const adapter = createMachineProbe();
  hub.registerProbe(adapter);
  const ports = {
    exec: host.exec,
    readTextFile: host.readTextFile,
    now: host.now,
    readRuntimeState: () => ({
      visible: view.visible,
      canopy: MACHINE_CANOPY,
      platform: host.getLocalPlatform?.() ?? "linux",
      home: host.getHome?.() ?? "",
      machines: host.getMachines(),
      spaces: host.getSpaces(),
    }),
  };
  const attach = (sched = scheduler) => hub.attach({ ports, scheduler: sched });
  const link = attach();
  const tick = async () => {
    link.reconcile();
    await hub.flush();
  };
  return { hub, adapter, view, link, attach, tick };
}

describe("Machine Collector — Linux /proc & df -Pk parsers and delta math", () => {
  it("parses /proc/stat aggregate CPU jiffies and computes two-sample CPU % delta", () => {
    const sample1 = [
      "cpu  1000 100 400 8000 200 50 50 0 0 0",
      "cpu0 500 50 200 4000 100 25 25 0 0 0",
      "intr 12345",
    ].join("\n");
    const sample2 = [
      "cpu  1250 100 500 8600 250 50 50 0 0 0",
      "cpu0 625 50 250 4300 125 25 25 0 0 0",
    ].join("\n");

    const s1 = parseLinuxProcStat(sample1);
    const s2 = parseLinuxProcStat(sample2);
    assert.deepEqual(s1, { total: 9800, idle: 8200 });
    assert.deepEqual(s2, { total: 10800, idle: 8850 });

    // dTotal = 1000, dIdle = 650 => busy = 350 => 35.0%
    assert.equal(computeLinuxCpuDelta(s1, s2), 35);
    assert.equal(computeLinuxCpuDelta(null, s2), null);
    assert.equal(computeLinuxCpuDelta(s2, s2), null);
    assert.equal(parseLinuxProcStat("invalid output"), null);
  });

  it("parses /proc/meminfo including MemAvailable, legacy fallback, and Swap", () => {
    const meminfo = [
      "MemTotal:       33554432 kB",
      "MemFree:         4194304 kB",
      "MemAvailable:   16777216 kB",
      "Buffers:         1048576 kB",
      "Cached:          8388608 kB",
      "SwapTotal:       4194304 kB",
      "SwapFree:        3145728 kB",
    ].join("\n");

    const parsed = parseLinuxMeminfo(meminfo);
    assert.deepEqual(parsed, {
      memTotalBytes: 33554432 * 1024,
      memUsedBytes: 16777216 * 1024,
      swapTotalBytes: 4194304 * 1024,
      swapUsedBytes: 1048576 * 1024,
    });

    // Legacy kernel without MemAvailable falls back to Total - Free - Buffers - Cached
    const legacy = [
      "MemTotal:        8388608 kB",
      "MemFree:         2097152 kB",
      "Buffers:          524288 kB",
      "Cached:          1572864 kB",
    ].join("\n");
    const legacyParsed = parseLinuxMeminfo(legacy);
    assert.equal(legacyParsed.memTotalBytes, 8388608 * 1024);
    assert.equal(legacyParsed.memUsedBytes, 4194304 * 1024);
    assert.equal(legacyParsed.swapTotalBytes, 0);
    assert.equal(legacyParsed.swapUsedBytes, 0);

    assert.equal(parseLinuxMeminfo(""), null);
  });

  it("parses /proc/net/dev skipping loopback and computes two-sample network throughput", () => {
    const net1 = [
      "Inter-|   Receive                                                |  Transmit",
      " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
      "    lo: 99999999   1000    0    0    0     0          0         0 99999999   1000    0    0    0     0       0          0",
      "  eth0: 1000000    1000    0    0    0     0          0         0  500000     500    0    0    0     0       0          0",
      " wlan0:  200000     200    0    0    0     0          0         0  100000     100    0    0    0     0       0          0",
    ].join("\n");
    const net2 = [
      "Inter-|   Receive                                                |  Transmit",
      " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
      "    lo: 199999999  2000    0    0    0     0          0         0 199999999  2000    0    0    0     0       0          0",
      "  eth0: 1560000    1400    0    0    0     0          0         0  548000     550    0    0    0     0       0          0",
      " wlan0:  200000     200    0    0    0     0          0         0  100000     100    0    0    0     0       0          0",
    ].join("\n");

    const n1 = parseLinuxNetDev(net1);
    const n2 = parseLinuxNetDev(net2);
    assert.deepEqual(n1, { rxBytes: 1_200_000, txBytes: 600_000 });
    assert.deepEqual(n2, { rxBytes: 1_760_000, txBytes: 648_000 });

    // First sample has no prior -> throughput hidden (null)
    assert.deepEqual(computeNetRateDelta(null, { ...n1, timestampMs: 10_000 }), {
      netUpBps: null,
      netDownBps: null,
    });

    // 4 seconds later: rx delta = 560,000 B => 140,000 B/s; tx delta = 48,000 B => 12,000 B/s
    assert.deepEqual(
      computeNetRateDelta({ ...n1, timestampMs: 10_000 }, { ...n2, timestampMs: 14_000 }),
      { netUpBps: 12_000, netDownBps: 140_000 },
    );

    // Counter reset (decreasing bytes) yields null instead of negative rate
    assert.deepEqual(
      computeNetRateDelta({ ...n2, timestampMs: 14_000 }, { rxBytes: 100, txBytes: 100, timestampMs: 18_000 }),
      { netUpBps: null, netDownBps: null },
    );
  });

  it("parses df -Pk output including wrapped device lines and mount points with spaces", () => {
    const standard = [
      "Filesystem     1024-blocks      Used Available Capacity Mounted on",
      "/dev/disk3s1s1   482797652 289831652 192966000    61%   /",
    ].join("\n");
    assert.deepEqual(parseDfPk(standard), {
      diskTotalBytes: 482797652 * 1024,
      diskFreeBytes: 192966000 * 1024,
    });

    const wrappedWithSpaces = [
      "Filesystem 1024-blocks Used Available Capacity Mounted on",
      "/dev/mapper/very-long-vg-name-root",
      "           104857600 41943040  62914560      40% /Volumes/My Work Drive",
    ].join("\n");
    assert.deepEqual(parseDfPk(wrappedWithSpaces), {
      diskTotalBytes: 104857600 * 1024,
      diskFreeBytes: 62914560 * 1024,
    });

    assert.equal(parseDfPk("Filesystem 1024-blocks Used Available Capacity Mounted on\n"), null);
  });
});

describe("Machine Collector — macOS & Windows parsers", () => {
  it("normalizes OS labels from uname -sm, /proc/sys/kernel/ostype, and Windows VersionString", () => {
    assert.equal(formatOsLabel("Darwin arm64"), "macOS arm64");
    assert.equal(formatOsLabel("Darwin x86_64"), "macOS x86_64");
    assert.equal(formatOsLabel("Linux x86_64"), "Linux x86_64");
    assert.equal(formatOsLabel("Linux\n"), "Linux");
    assert.equal(formatOsLabel("Microsoft Windows NT 10.0.22631.0"), "Windows");
    assert.equal(formatOsLabel(""), null);
  });

  it("parses macOS ps -A -o %cpu normalized by hw.logicalcpu and clamps to [0, 100]", () => {
    const psOut = [
      "%CPU",
      " 42.5",
      "110.5",
      "  7.0",
      "  0.0",
    ].join("\n");
    // Total = 160.0 across 8 logical cores => 20.0%
    assert.equal(parseMacCpu(psOut, "8\n"), 20);
    // Clamped to 100 when transient ps sum exceeds 100 * cores
    assert.equal(parseMacCpu("%CPU\n500.0\n", "4"), 100);
    assert.equal(parseMacCpu(psOut, "0"), null);
    assert.equal(parseMacCpu("", "8"), null);
  });

  it("parses macOS hw.memsize + vm_stat (16384B Apple Silicon pages) + sysctl vm.swapusage", () => {
    const memsize = String(32 * 1024 ** 3) + "\n"; // 32 GiB
    const vmStat = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                               12345.",
      "Pages active:                            500000.",
      "Pages inactive:                          200000.",
      "Pages speculative:                         5000.",
      "Pages throttled:                              0.",
      "Pages wired down:                        250000.",
      "Pages purgeable:                          10000.",
      "Pages occupied by compressor:            150000.",
    ].join("\n");
    const swapOut = "vm.swapusage: total = 2048.00M  used = 512.50M  free = 1535.50M  (encrypted)\n";

    const parsed = parseMacMemory(memsize, vmStat, swapOut);
    // active(500k) + wired(250k) + compressor(150k) = 900,000 pages * 16384 = 14,745,600,000 B
    assert.equal(parsed.memTotalBytes, 32 * 1024 ** 3);
    assert.equal(parsed.memUsedBytes, 900_000 * 16384);
    assert.equal(parsed.swapTotalBytes, 2048 * 1024 ** 2);
    assert.equal(parsed.swapUsedBytes, Math.round(512.5 * 1024 ** 2));

    // Works cleanly when swapusage is unavailable
    const noSwap = parseMacMemory(memsize, vmStat, "");
    assert.equal(noSwap.memUsedBytes, 900_000 * 16384);
    assert.equal(noSwap.swapTotalBytes, null);
    assert.equal(noSwap.swapUsedBytes, null);
  });

  it("parses macOS netstat -ib using <Link#> rows only, skipping lo0 and IPv4/IPv6 duplicates, and handling omitted Address", () => {
    const netstatOut = [
      "Name  Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll",
      "lo0   16384 <Link#1>                         10000     0   99999999    10000     0   99999999     0",
      "lo0   16384 127           127.0.0.1          10000     -   99999999    10000     -   99999999     -",
      "en0   1500  <Link#6>      a4:83:e7:11:22:33   5000     0    2000000     4000     0    1000000     0",
      "en0   1500  192.168.1     192.168.1.42        5000     -    2000000     4000     -    1000000     -",
      "utun0 1380  <Link#14>                          500     0     350000      300     0     150000     0",
      "en0   1500  fe80::1%en0   fe80::a683:e7ff     5000     -    2000000     4000     -    1000000     -",
    ].join("\n");

    const parsed = parseMacNetstatIb(netstatOut);
    // en0 (2,000,000 / 1,000,000) + utun0 (350,000 / 150,000)
    assert.deepEqual(parsed, {
      rxBytes: 2_350_000,
      txBytes: 1_150_000,
    });
    assert.equal(parseMacNetstatIb("Name Mtu Network\n"), null);
  });

  it("parses coalesced Windows PowerShell JSON probe output and validates script", () => {
    assert.equal(typeof WINDOWS_TELEMETRY_PS_SCRIPT, "string");
    assert.match(WINDOWS_TELEMETRY_PS_SCRIPT, /Win32_OperatingSystem/);
    assert.match(WINDOWS_TELEMETRY_PS_SCRIPT, /Get-PSDrive/);
    assert.match(WINDOWS_TELEMETRY_PS_SCRIPT, /Get-NetAdapterStatistics/);

    const psJson = JSON.stringify({
      os: "Microsoft Windows NT 10.0.22631.0",
      cpuPct: 24.6,
      memTotalKb: 33554432,
      memFreeKb: 16777216,
      swapTotalKb: 4194304,
      swapFreeKb: 3145728,
      diskFreeBytes: 214748364800,
      diskTotalBytes: 536870912000,
      netRxBytes: 8500000,
      netTxBytes: 4200000,
    });

    const parsed = parseWindowsTelemetryJson(psJson);
    assert.deepEqual(parsed, {
      osLabel: "Windows",
      cpuPct: 24.6,
      memTotalBytes: 33554432 * 1024,
      memUsedBytes: 16777216 * 1024,
      swapTotalBytes: 4194304 * 1024,
      swapUsedBytes: 1048576 * 1024,
      diskFreeBytes: 214748364800,
      diskTotalBytes: 536870912000,
      netRxBytes: 8500000,
      netTxBytes: 4200000,
    });

    assert.equal(parseWindowsTelemetryJson("not json"), null);
  });
});

describe("Machine Collector — multi-host scheduling, cadences, timeout, visibility, and hub integration", () => {
  it("runs Linux zero-spawn /proc reads at 4s, df -Pk at 30s, hides 1st-sample net delta, and skips non-ready hosts", async () => {
    let nowMs = 1_000_000;
    let sampleStep = 0;
    const execCalls = [];
    const readCalls = [];
    let setSharedCalls = 0;

    const rig = machineRig({
      getMachines: () => [
        { name: null, layout: "ready" },
        { name: "offline-box", layout: "unavailable" },
        { name: "booting-box", layout: "loading" },
      ],
      getSpaces: () => [
        { id: "sp-1", active: true, folder: "/home/dev/repo", machine: null },
        { id: "sp-2", active: false, folder: "/home/dev/other", machine: null },
        { id: "sp-3", active: false, folder: "/srv/off", machine: "offline-box" },
      ],
      getLocalPlatform: () => "linux",
      getHome: () => "/home/dev",
      now: () => nowMs,
      async readTextFile(filePath, opts) {
        readCalls.push({ filePath, on: opts?.on ?? null });
        if (filePath === "/proc/sys/kernel/ostype") return "Linux\n";
        if (filePath === "/proc/stat") {
          return sampleStep === 0
            ? "cpu  1000 0 500 8500 0 0 0 0\n"
            : "cpu  1200 0 600 9200 0 0 0 0\n";
        }
        if (filePath === "/proc/meminfo") {
          return [
            "MemTotal:       16777216 kB",
            "MemAvailable:    8388608 kB",
            "SwapTotal:       2097152 kB",
            "SwapFree:        1572864 kB",
          ].join("\n");
        }
        if (filePath === "/proc/net/dev") {
          return sampleStep === 0
            ? "Inter-|\n face |\n eth0: 1000000 0 0 0 0 0 0 0 500000 0 0 0 0 0 0 0\n"
            : "Inter-|\n face |\n eth0: 1400000 0 0 0 0 0 0 0 580000 0 0 0 0 0 0 0\n";
        }
        return null;
      },
      async exec(cmd, args, opts) {
        execCalls.push({ cmd, args, opts });
        if (cmd === "df") {
          return {
            code: 0,
            stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 200000000 50000000 150000000 25% /\n",
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
    });

    const { hub } = rig;
    // Two split panes + status bar attach -> one adapter, zero setShared
    assert.equal(hub.registerProbe(createMachineProbe()), rig.adapter, "an equal version keeps the registered adapter");
    const second = rig.attach();

    // Wait for the initial probe launched by the first reconcile
    await rig.tick();

    // Non-ready remote hosts must have ZERO exec or readTextFile calls
    assert.equal(execCalls.some((c) => c.opts?.on === "offline-box" || c.opts?.on === "booting-box"), false);
    assert.equal(readCalls.some((c) => c.on === "offline-box" || c.on === "booting-box"), false);
    // Linux CPU/RAM/Net used zero exec spawns; only df -Pk spawned once with 5s timeout
    assert.equal(execCalls.length, 1);
    assert.equal(execCalls[0].cmd, "df");
    assert.deepEqual(execCalls[0].args, ["-Pk", "/home/dev/repo"]);
    assert.equal(execCalls[0].opts.timeout, MACHINE_PROBE_TIMEOUT_MS);

    const snap1 = hub.getSnapshot();
    assert.equal(snap1.machines.local.health, "ready");
    assert.equal(snap1.machines.local.osLabel, "Linux");
    assert.equal(snap1.machines.local.cpuPct, null, "1st Linux /proc/stat sample awaits 2nd sample");
    assert.equal(snap1.machines.local.netUpBps, null, "1st sample hides net up rate");
    assert.equal(snap1.machines.local.netDownBps, null, "1st sample hides net down rate");
    assert.equal(snap1.machines.local.memUsedBytes, 8388608 * 1024);
    assert.equal(snap1.machines.local.diskFreeBytes, 150000000 * 1024);
    assert.equal(snap1.machines["offline-box"].health, "unavailable");
    assert.equal(snap1.machines["booting-box"].health, "loading");

    // Tick at +2s (< 4s cadence): must NOT re-probe
    nowMs += 2000;
    const readsBefore = readCalls.length;
    await rig.tick();
    assert.equal(readCalls.length, readsBefore);
    assert.equal(execCalls.length, 1);

    // Tick at +4s (reaches 4s cadence, < 30s disk cadence): reads /proc again, skips df -Pk
    sampleStep = 1;
    nowMs += 2000; // total +4000ms
    await rig.tick();
    assert.equal(execCalls.length, 1, "df -Pk must not re-run before 30s disk cadence");

    const snap2 = hub.getSnapshot();
    // dTotal = 1000, dIdle = 700 => 30%
    assert.equal(snap2.machines.local.cpuPct, 30);
    // tx delta = 80,000 B / 4s = 20,000 B/s; rx delta = 400,000 B / 4s = 100,000 B/s
    assert.equal(snap2.machines.local.netUpBps, 20_000);
    assert.equal(snap2.machines.local.netDownBps, 100_000);

    // Tick at +30s: disk probe runs again
    nowMs += DISK_SAMPLE_CADENCE_MS;
    await rig.tick();
    assert.equal(execCalls.length, 2, "df -Pk runs again at 30s cadence");
    assert.equal(setSharedCalls, 0);

    await rig.link.detach();
    await second.detach();
  });

  it("collects macOS local + Windows remote on their respective 4s / 10s cadences, handles 5s timeout errors, and pauses while hidden", async () => {
    let nowMs = 5_000_000;
    let winStep = 0;
    let macStep = 0;
    const execCalls = [];
    let failFlaky = true;

    const rig = machineRig({
      getMachines: () => [
        { name: null, layout: "ready" },
        { name: "win-box", layout: "ready" },
        { name: "flaky-box", layout: "ready" },
      ],
      getSpaces: () => [
        { id: "s1", active: true, folder: "/Users/alice/app", machine: null },
        { id: "s2", active: false, folder: "C:\\src\\app", machine: "win-box" },
        { id: "s3", active: false, folder: "/srv/flaky", machine: "flaky-box" },
      ],
      getLocalPlatform: () => "macos",
      getHome: () => "/Users/alice",
      now: () => nowMs,
      async readTextFile(path, opts) {
        if (opts?.on === "flaky-box") throw new Error("timeout");
        return null; // neither win-box nor macOS has /proc
      },
      async exec(cmd, args, opts) {
        execCalls.push({ cmd, args, on: opts?.on ?? null, timeout: opts?.timeout });
        assert.equal(opts?.timeout, MACHINE_PROBE_TIMEOUT_MS, "every exec must enforce 5s timeout");

        if (opts?.on === "flaky-box") {
          if (failFlaky) throw new Error("ETIMEDOUT");
          return { code: 1, stdout: "", stderr: "err" };
        }

        if (opts?.on === "win-box") {
          if (cmd === "uname") return { code: 1, stdout: "", stderr: "not found" };
          if (cmd === "powershell") {
            const rx = winStep === 0 ? 1_000_000 : 2_000_000;
            const tx = winStep === 0 ? 500_000 : 750_000;
            return {
              code: 0,
              stdout: JSON.stringify({
                os: "Microsoft Windows NT 10.0.22631.0",
                cpuPct: 33,
                memTotalKb: 16777216,
                memFreeKb: 4194304,
                swapTotalKb: 2097152,
                swapFreeKb: 2097152,
                diskFreeBytes: 120 * 1024 ** 3,
                diskTotalBytes: 500 * 1024 ** 3,
                netRxBytes: rx,
                netTxBytes: tx,
              }),
              stderr: "",
            };
          }
        }

        // Local macOS
        if (cmd === "uname") return { code: 0, stdout: "Darwin arm64\n", stderr: "" };
        if (cmd === "sysctl" && args[0] === "-n" && args[1] === "hw.logicalcpu") {
          return { code: 0, stdout: "10\n", stderr: "" };
        }
        if (cmd === "sysctl" && args[0] === "-n" && args[1] === "hw.memsize") {
          return { code: 0, stdout: String(32 * 1024 ** 3) + "\n", stderr: "" };
        }
        if (cmd === "ps") return { code: 0, stdout: "%CPU\n180.0\n", stderr: "" };
        if (cmd === "vm_stat") {
          return {
            code: 0,
            stdout: [
              "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
              "Pages active: 1000000.",
              "Pages wired down: 500000.",
              "Pages occupied by compressor: 300000.",
            ].join("\n"),
            stderr: "",
          };
        }
        if (cmd === "sysctl" && args[0] === "vm.swapusage") {
          return { code: 0, stdout: "vm.swapusage: total = 1024.00M  used = 256.00M  free = 768.00M\n", stderr: "" };
        }
        if (cmd === "netstat") {
          const rx = macStep === 0 ? 500_000 : 900_000;
          const tx = macStep === 0 ? 100_000 : 140_000;
          return {
            code: 0,
            stdout: [
              "Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll",
              `en0 1500 <Link#6> aa:bb:cc:dd:ee:ff 10 0 ${rx} 10 0 ${tx} 0`,
            ].join("\n"),
            stderr: "",
          };
        }
        if (cmd === "df") {
          return {
            code: 0,
            stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 400000000 200000000 200000000 50% /\n",
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    });

    const { hub } = rig;
    await rig.tick();

    const snap1 = hub.getSnapshot();
    assert.equal(snap1.machines.local.osLabel, "macOS arm64");
    assert.equal(snap1.machines.local.cpuPct, 18);
    assert.equal(snap1.machines.local.netUpBps, null);
    assert.equal(snap1.machines["win-box"].osLabel, "Windows");
    assert.equal(snap1.machines["win-box"].cpuPct, 33);
    assert.equal(snap1.machines["win-box"].netUpBps, null, "Windows 1st sample hides net delta");

    // Verify Windows uses -NoProfile single coalesced PowerShell probe
    const winPs1 = execCalls.filter((c) => c.on === "win-box" && c.cmd === "powershell");
    assert.equal(winPs1.length, 1);
    assert.equal(winPs1[0].args[0], "-NoProfile");

    // Advance 4s: macOS samples again (and caches uname/hw.logicalcpu/hw.memsize); Windows waits for 10s
    macStep = 1;
    nowMs += UNIX_SAMPLE_CADENCE_MS;
    await rig.tick();

    assert.equal(execCalls.filter((c) => c.on === null && c.cmd === "uname").length, 1, "uname -sm cached once");
    assert.equal(
      execCalls.filter((c) => c.on === null && c.cmd === "sysctl" && c.args[1] === "hw.logicalcpu").length,
      1,
      "hw.logicalcpu cached once",
    );
    assert.equal(
      execCalls.filter((c) => c.on === "win-box" && c.cmd === "powershell").length,
      1,
      "Windows must not re-run at 4s (< 10s cadence)",
    );
    assert.equal(hub.getSnapshot().machines.local.netUpBps, 10_000);
    assert.equal(hub.getSnapshot().machines.local.netDownBps, 100_000);

    // Pause while window is hidden: advancing 15s triggers ZERO probes
    rig.view.visible = false;
    const countWhileHiddenStart = execCalls.length;
    nowMs += 15_000;
    await rig.tick();
    assert.equal(execCalls.length, countWhileHiddenStart, "hidden window must run zero probes");

    // Resume visibility: Windows (>=10s elapsed) probes again and computes net delta
    winStep = 1;
    rig.view.visible = true;
    await rig.tick();
    const winPs2 = execCalls.filter((c) => c.on === "win-box" && c.cmd === "powershell");
    assert.equal(winPs2.length, 2);
    // Elapsed = 19s (4s + 15s): rx delta 1,000,000 / 19, tx delta 250,000 / 19
    assert.ok(hub.getSnapshot().machines["win-box"].netDownBps > 50_000);
    assert.ok(hub.getSnapshot().machines["win-box"].netUpBps > 12_000);

    await rig.link.detach();
  });

  it("drops stale baselines on unavailable->ready reconnect and ignores late in-flight results after stop()", async () => {
    let nowMs = 10_000_000;
    let hostHealth = "ready";
    let step = 0;
    let resolveDelayedRead = null;

    const rig = machineRig({
      getMachines: () => [{ name: "srv", layout: hostHealth }],
      getSpaces: () => [{ id: "sp", active: true, folder: "/srv/app", machine: "srv" }],
      getLocalPlatform: () => "linux",
      now: () => nowMs,
      async readTextFile(filePath) {
        if (filePath === "/proc/sys/kernel/ostype") return "Linux\n";
        if (filePath === "/proc/stat") {
          if (step === 99) {
            return new Promise((resolve) => {
              resolveDelayedRead = () => resolve("cpu  9999 0 9999 1000 0 0 0 0\n");
            });
          }
          return step === 0
            ? "cpu  1000 0 500 8500 0 0 0 0\n"
            : "cpu  2000 0 800 9000 0 0 0 0\n";
        }
        if (filePath === "/proc/meminfo") {
          return "MemTotal: 8388608 kB\nMemAvailable: 4194304 kB\n";
        }
        if (filePath === "/proc/net/dev") {
          return step === 0
            ? "Inter-|\n face |\n eth0: 100000 0 0 0 0 0 0 0 50000 0 0 0 0 0 0 0\n"
            : "Inter-|\n face |\n eth0: 900000 0 0 0 0 0 0 0 450000 0 0 0 0 0 0 0\n";
        }
        return null;
      },
      async exec() {
        return { code: 1, stdout: "", stderr: "" };
      },
    });

    const { hub } = rig;
    await rig.tick();
    assert.equal(hub.getSnapshot().machines.srv.netUpBps, null);

    // Go offline -> resets baseline
    hostHealth = "unavailable";
    nowMs += 4000;
    await rig.tick();
    assert.equal(hub.getSnapshot().machines.srv.health, "unavailable");

    // Reconnect -> 1st post-reconnect sample suppresses net delta rather than computing across downtime
    hostHealth = "ready";
    step = 1;
    nowMs += 60_000;
    await rig.tick();
    assert.equal(hub.getSnapshot().machines.srv.health, "ready");
    assert.equal(hub.getSnapshot().machines.srv.netUpBps, null);
    assert.equal(hub.getSnapshot().machines.srv.cpuPct, null);

    // Launch a slow in-flight probe then detach the last mod (which stops the hub)
    step = 99;
    nowMs += 4000;
    rig.link.reconcile();
    const detached = rig.link.detach();
    assert.equal(hub.isRunning(), false);
    const beforeLate = hub.getSnapshot().updatedAt;
    resolveDelayedRead?.();
    await detached;
    assert.equal(hub.getSnapshot().updatedAt, beforeLate, "late probe after stop() must not mutate hub");
  });
});

describe("Multi-Machine Summary model & explicit popup height computation", () => {
  it("projects per-machine connection state, OS, CPU/RAM/Swap/Disk/Net, critical RAM flag (>=85%), and active agent counts", () => {
    const summary = projectMachineSummary({
      machines: [
        { name: "vps-prod", layout: "ready" },
        { name: null, layout: "ready" },
        { name: "build-arm", layout: "unavailable" },
      ],
      spaces: [
        { id: "sp-local", machine: null, active: true },
        { id: "sp-vps", machine: "vps-prod", active: false },
        { id: "sp-build", machine: "build-arm", active: false },
      ],
      agents: [
        { address: "t1", space: "sp-local", status: "working" },
        { address: "t2", space: "sp-local", status: "blocked" },
        { address: "vps-prod/t9", space: "sp-vps", status: "working" },
        { address: "vps-prod/t10", space: "sp-vps", status: "done" },
        { address: "vps-prod/t11", space: "sp-vps", status: "idle" },
      ],
      activeMachine: null,
      telemetry: {
        machines: {
          local: {
            health: "ready",
            osLabel: "macOS arm64",
            cpuPct: 18.4,
            memUsedBytes: 14.2 * 1024 ** 3,
            memTotalBytes: 32 * 1024 ** 3,
            swapUsedBytes: 512 * 1024 ** 2,
            swapTotalBytes: 2 * 1024 ** 3,
            diskFreeBytes: 184 * 1024 ** 3,
            netUpBps: 12 * 1024,
            netDownBps: 140 * 1024,
          },
          "vps-prod": {
            health: "ready",
            osLabel: "Linux x86_64",
            cpuPct: 64,
            memUsedBytes: 28 * 1024 ** 3,
            memTotalBytes: 32 * 1024 ** 3,
            swapUsedBytes: 0,
            swapTotalBytes: 0,
            diskFreeBytes: 62 * 1024 ** 3,
            netUpBps: null,
            netDownBps: null,
          },
          "build-arm": {
            health: "unavailable",
          },
        },
      },
    });

    assert.equal(summary.totalMachines, 3);
    assert.equal(summary.readyMachines, 2);
    assert.equal(summary.totalAgents, 5);
    assert.equal(summary.totalWorking, 2);
    assert.equal(summary.totalBlocked, 1);

    // Local computer is ordered first, followed by remotes sorted by name
    assert.deepEqual(
      summary.cards.map((c) => c.key),
      ["local", "build-arm", "vps-prod"],
    );

    const local = summary.cards[0];
    assert.equal(local.name, "This computer");
    assert.equal(local.icon, "monitor");
    assert.equal(local.isActive, true);
    assert.equal(local.health, "ready");
    assert.equal(local.osLabel, "macOS arm64");
    assert.equal(local.cpuPct, 18);
    assert.equal(local.cpuText, "18%");
    assert.equal(local.memCritical, false);
    assert.equal(local.memText, "14.2/32G");
    assert.equal(local.swapText, "512M/2G");
    assert.equal(local.diskText, "184G free");
    assert.equal(local.netText, "↑12 ↓140 KB/s");
    assert.equal(local.agentTotal, 2);
    assert.equal(local.agentWorking, 1);
    assert.equal(local.agentBlocked, 1);

    const offline = summary.cards[1];
    assert.equal(offline.name, "build-arm");
    assert.equal(offline.icon, "server");
    assert.equal(offline.health, "unavailable");
    assert.equal(offline.healthLabel, "Offline");
    assert.equal(offline.agentTotal, 0);

    const vps = summary.cards[2];
    assert.equal(vps.memPct, 88);
    assert.equal(vps.memCritical, true, "RAM >= 85% must elevate critical flag");
    assert.equal(vps.swapText, null, "zero swap total hides swap readout");
    assert.equal(vps.netText, null, "missing net delta hides throughput");
    assert.equal(vps.agentTotal, 3);
    assert.equal(vps.agentWorking, 1);
    assert.equal(vps.agentBlocked, 0);
  });

  it("computes bounded non-zero explicit popup heights <= overlay height - 8 across 0..10 machines", () => {
    assert.equal(MACHINE_SUMMARY_POPUP_WIDTH, 380);
    assert.equal(MACHINE_SUMMARY_POPUP_HEIGHT, 420);
    assert.ok(MACHINE_SUMMARY_MAX_HEIGHT <= MACHINE_SUMMARY_POPUP_HEIGHT - 8);

    const emptyH = estimateMachineSummaryHeight({ cards: [] });
    assert.equal(emptyH, MACHINE_SUMMARY_MIN_HEIGHT);

    const oneReadyH = estimateMachineSummaryHeight({
      cards: [{ health: "ready", swapText: null, netText: null }],
    });
    const oneOfflineH = estimateMachineSummaryHeight({
      cards: [{ health: "unavailable", swapText: null, netText: null }],
    });
    assert.ok(oneReadyH > oneOfflineH);
    assert.ok(oneReadyH > MACHINE_SUMMARY_MIN_HEIGHT);
    assert.ok(oneReadyH < MACHINE_SUMMARY_MAX_HEIGHT);

    const manyH = estimateMachineSummaryHeight({
      cards: Array.from({ length: 8 }, () => ({ health: "ready", swapText: "1G/4G", netText: "↑1 ↓2 KB/s" })),
    });
    assert.equal(manyH, MACHINE_SUMMARY_MAX_HEIGHT);
  });
});

describe("Status Bar hardware chips — global.cpu_ram, global.disk & global.net", () => {
  it("projects global.cpu_ram (elevating critical ONLY at RAM >= 85%) and independent global.disk / global.net with graceful collapse", () => {
    const canopy = {
      statusBar: {
        visible: true,
        left: ["global.host", "global.cpu_ram", "global.disk", "global.net"],
        right: [],
      },
    };

    // Normal RAM (< 85%) + disk-only (1st net sample still null -> only global.net collapses)
    const normalRow = projectStatusBarRow({
      activeSpace: { id: "sp1", machine: null },
      machines: [{ name: null, layout: "ready" }],
      canopy,
      telemetry: {
        machines: {
          local: {
            cpuPct: 18.2,
            memUsedBytes: 14.2 * 1024 ** 3,
            memTotalBytes: 32 * 1024 ** 3,
            diskFreeBytes: 184 * 1024 ** 3,
            netUpBps: null,
            netDownBps: null,
          },
        },
        agents: {},
        git: {},
      },
    });
    const cpuRamNormal = normalRow.left.find((c) => c.id === "global.cpu_ram");
    assert.equal(cpuRamNormal.kind, "cpu_ram");
    assert.equal(cpuRamNormal.text, "CPU 18% · RAM 14.2/32G");
    assert.equal(cpuRamNormal.cpuText, "CPU 18%");
    assert.equal(cpuRamNormal.ramText, "RAM 14.2/32G");
    assert.equal(cpuRamNormal.memPct, 44);
    assert.equal(cpuRamNormal.critical, false);

    const diskOnly = normalRow.left.find((c) => c.id === "global.disk");
    assert.equal(diskOnly.text, "Disk 184G free");
    assert.equal(normalRow.left.find((c) => c.id === "global.net"), undefined);

    // Critical RAM (>= 85%) + both disk and mixed KB/s and MB/s net throughput
    const highMemRow = projectStatusBarRow({
      activeSpace: { id: "sp1", machine: null },
      machines: [{ name: null, layout: "ready" }],
      canopy,
      telemetry: {
        machines: {
          local: {
            cpuPct: 12,
            memUsedBytes: 27.5 * 1024 ** 3,
            memTotalBytes: 32 * 1024 ** 3,
            diskFreeBytes: 184 * 1024 ** 3,
            netUpBps: 12 * 1024,
            netDownBps: 2.4 * 1024 ** 2,
          },
        },
        agents: {},
        git: {},
      },
    });
    const cpuRamHigh = highMemRow.left.find((c) => c.id === "global.cpu_ram");
    assert.equal(cpuRamHigh.memPct, 86);
    assert.equal(cpuRamHigh.critical, true);

    assert.equal(highMemRow.left.find((c) => c.id === "global.disk").text, "Disk 184G free");
    assert.equal(highMemRow.left.find((c) => c.id === "global.net").text, "↑12 KB/s ↓2.4 MB/s");

    // Partial OS availability: RAM-only without CPU (e.g. Linux 1st sample before 2nd /proc/stat)
    const linuxFirstSample = projectStatusBarRow({
      activeSpace: { id: "sp1", machine: null },
      machines: [{ name: null, layout: "ready" }],
      canopy,
      telemetry: {
        machines: {
          local: {
            cpuPct: null,
            memUsedBytes: 8 * 1024 ** 3,
            memTotalBytes: 16 * 1024 ** 3,
            diskFreeBytes: null,
            netUpBps: null,
            netDownBps: null,
          },
        },
        agents: {},
        git: {},
      },
    });
    const ramOnly = linuxFirstSample.left.find((c) => c.id === "global.cpu_ram");
    assert.equal(ramOnly.text, "RAM 8/16G");
    assert.equal(ramOnly.cpuText, null);
    assert.equal(ramOnly.ramText, "RAM 8/16G");
    assert.equal(linuxFirstSample.left.find((c) => c.id === "global.disk"), undefined);
    assert.equal(linuxFirstSample.left.find((c) => c.id === "global.net"), undefined);
  });

  it("resolves connected-host emerald hex to #26864e (light) and #3fae6a (dark)", () => {
    assert.equal(resolveHostReadyColor({ chrome: "#f5f5f5" }), "#26864e");
    assert.equal(resolveHostReadyColor({ chrome: "#1c1e24" }), "#3fae6a");
  });

  it("anchors Machine Summary popup cleanly above the 28px Status Bar with an 8px gap and respects zoom & viewport clamping", () => {
    assert.equal(STATUS_BAR_HEIGHT_PX, 28);
    assert.equal(MACHINE_SUMMARY_STATUS_GAP_PX, 8);
    assert.equal(MACHINE_SUMMARY_EDGE_MARGIN_PX, 12);

    const popupHeight = 260;
    const at = computeMachineSummaryAnchor({
      viewport: { width: 1440, height: 900 },
      popupHeight,
      triggerBounds: { x: 286, y: 874, width: 110, height: 20 },
      zoom: 1,
    });
    // Exact formula: y = Math.max(12, vp.height - 28 - 8 - popupHeight) = 900 - 36 - 260 = 604
    assert.deepEqual(at, { x: 286, y: 604 });
    assert.equal(at.y + popupHeight, 900 - 28 - 8);

    // Clamps x to viewport right edge when clicked near right side
    const clampedRight = computeMachineSummaryAnchor({
      viewport: { width: 1200, height: 800 },
      popupHeight: 240,
      triggerBounds: { x: 1100, y: 775, width: 80, height: 20 },
      zoom: 1,
    });
    assert.equal(clampedRight.x, 1200 - MACHINE_SUMMARY_POPUP_WIDTH - 12);
    assert.equal(clampedRight.y, 800 - 28 - 8 - 240);

    // Clamps y >= 12 on short viewports
    const shortVp = computeMachineSummaryAnchor({
      viewport: { width: 800, height: 300 },
      popupHeight: 350,
      sidebarWidth: 272,
      zoom: 1,
    });
    assert.equal(shortVp.y, 12);
    assert.equal(shortVp.x, 286);

    // Scales cleanly when settings().zoom > 1
    const zoomed = computeMachineSummaryAnchor({
      viewport: { width: 1800, height: 1125 }, // 1440x900 logical at 1.25x zoom
      popupHeight: 260,
      sidebarWidth: 272,
      zoom: 1.25,
    });
    assert.equal(zoomed.y, Math.round(604 * 1.25));
    assert.equal(zoomed.x, Math.round((272 + 14) * 1.25));

    // Ambient window.viewport_size() reader handles live window and throwing ambient access cleanly
    assert.deepEqual(
      readMachineSummaryViewport({ window: { viewport_size: () => ({ width: 1280, height: 720 }) } }),
      { width: 1280, height: 720 },
    );
    assert.equal(
      readMachineSummaryViewport({
        window: {
          viewport_size() {
            throw new Error("outside host call");
          },
        },
      }),
      null,
    );
  });

  it("resolves per-machine urgent blocked target (pane.focus preferred, agent.focus fallback) and wires clickable pill in Machine Summary popup", () => {
    const spaces = [
      { id: "sp-local", machine: null },
      { id: "sp-vps", machine: "vps-prod" },
    ];
    const agents = [
      { address: "t1", pane: "p1", space: "sp-local", status: "blocked", seq: 10 },
      { address: "t2", pane: "p2", space: "sp-local", status: "blocked", seq: 25 },
      { address: "t3", pane: "p3", space: "sp-local", status: "working", seq: 99 },
      { address: "vps-prod/t8", pane: null, space: "sp-vps", status: "blocked", seq: 7 },
    ];

    const localTarget = resolveMachineBlockedTarget({ machine: null, agents, spaces });
    assert.deepEqual(localTarget, {
      kind: "focus-blocked",
      machine: null,
      pane: "p2",
      terminal: "t2",
      command: "pane.focus",
      args: { pane: "p2" },
    });

    const vpsTarget = resolveMachineBlockedTarget({ machine: "vps-prod", agents, spaces });
    assert.deepEqual(vpsTarget, {
      kind: "focus-blocked",
      machine: "vps-prod",
      pane: null,
      terminal: "vps-prod/t8",
      command: "agent.focus",
      args: { terminal: "vps-prod/t8" },
    });

    assert.equal(resolveMachineBlockedTarget({ machine: "idle-box", agents, spaces }), null);

    // projectMachineSummary exposes blockedTarget on each card
    const summary = projectMachineSummary({
      machines: [
        { name: null, layout: "ready" },
        { name: "vps-prod", layout: "ready" },
      ],
      spaces,
      agents,
    });
    assert.deepEqual(summary.cards.find((c) => c.key === "local").blockedTarget, localTarget);
    assert.deepEqual(summary.cards.find((c) => c.key === "vps-prod").blockedTarget, vpsTarget);

    // Popup view wires clickable pill with stop_propagation and ▸ cue
    const popupSrc = fs.readFileSync(
      new URL("../mods/arbor-status/machine-summary-popup.js", import.meta.url),
      "utf8",
    );
    assert.match(popupSrc, /arbor-machine-blocked-\$\{card\.key\}/);
    assert.match(popupSrc, /onFocusBlocked\(card\.blockedTarget\)/);
    assert.match(popupSrc, /child\("▸"\)/);
  });

  it("replaces a stale machine adapter, keeps sampling from arbor-pane after arbor-status detaches, and cancels timers on hide and final detach", async () => {
    let nowMs = 2_000_000;
    let step = 0;
    const timers = [];
    const scheduler = (mod) => ({
      scheduleEvery(ms, fn) {
        const entry = { mod, ms, fn, cancelled: false };
        timers.push(entry);
        return {
          cancel() {
            entry.cancelled = true;
          },
          isDone() {
            return entry.cancelled;
          },
        };
      },
    });
    const live = () => timers.filter((t) => !t.cancelled);

    const host = {
      getMachines: () => [{ name: null, layout: "ready" }],
      getSpaces: () => [{ id: "sp1", active: true, folder: "/home/dev/repo", machine: null }],
      getLocalPlatform: () => "linux",
      getHome: () => "/home/dev",
      now: () => nowMs,
      async readTextFile(filePath) {
        if (filePath === "/proc/sys/kernel/ostype") return "Linux\n";
        if (filePath === "/proc/stat") {
          return step === 0
            ? "cpu  1000 0 500 8500 0 0 0 0\n"
            : "cpu  1300 0 700 9000 0 0 0 0\n";
        }
        if (filePath === "/proc/meminfo") {
          return "MemTotal: 16777216 kB\nMemAvailable: 8388608 kB\n";
        }
        if (filePath === "/proc/net/dev") {
          return step === 0
            ? "Inter-|\n face |\n eth0: 1000000 0 0 0 0 0 0 0 500000 0 0 0 0 0 0 0\n"
            : "Inter-|\n face |\n eth0: 1400000 0 0 0 0 0 0 0 580000 0 0 0 0 0 0 0\n";
        }
        return null;
      },
      async exec(cmd) {
        if (cmd === "df") {
          return {
            code: 0,
            stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 200000000 50000000 150000000 25% /\n",
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    };

    // arbor-status attaches first; an older adapter version never displaces the current one.
    const rig = machineRig(host, { scheduler: scheduler("arbor-status") });
    const { hub } = rig;
    const stale = { id: "machine", version: MACHINE_COLLECTOR_VERSION - 1, cadenceMs: MACHINE_TICK_MS, probe: async () => {} };
    assert.equal(hub.registerProbe(stale), rig.adapter);
    assert.equal(hub.registerProbe(createPaneMachineProbe()), rig.adapter, "pane mirror keeps the registered equal version");
    const pane = rig.attach(scheduler("arbor-pane"));

    await rig.tick();
    pane.reconcile(scheduler("arbor-pane"));
    assert.equal(live().length, 1);
    assert.equal(live()[0].mod, "arbor-status");
    assert.equal(live()[0].ms, MACHINE_TICK_MS);
    assert.equal(hub.getSnapshot().machines.local.diskFreeBytes, 150000000 * 1024);

    // Hiding the Status Bar detaches arbor-status; its timer moves to arbor-pane
    await rig.link.detach();
    assert.equal(hub.isRunning(), true);
    assert.equal(live().length, 1);
    assert.equal(live()[0].mod, "arbor-pane");

    // Advance 4s and fire the moved 1000ms timer -> CPU & Net update for arbor-pane
    step = 1;
    nowMs += UNIX_SAMPLE_CADENCE_MS;
    live()[0].fn();
    await hub.flush();
    assert.equal(hub.getSnapshot().machines.local.cpuPct, 50);
    assert.equal(hub.getSnapshot().machines.local.netUpBps, 20_000);
    assert.equal(hub.getSnapshot().machines.local.netDownBps, 100_000);

    // Window hidden -> the next reconcile cancels the timer; shown again -> it re-arms
    rig.view.visible = false;
    pane.reconcile();
    assert.equal(live().length, 0);
    rig.view.visible = true;
    pane.reconcile();
    assert.equal(live().length, 1);

    // Final detach (arbor-pane) stops the hub and cancels the timer within the quit budget
    await pane.detach();
    assert.equal(hub.isRunning(), false);
    assert.equal(live().length, 0);

    // Also verify status bar Account Usage popup anchoring reuses computeMachineSummaryAnchor above 28px bar
    const quotaAt = computeMachineSummaryAnchor({
      viewport: { width: 1440, height: 900 },
      popupHeight: 360,
      popupWidth: ACCOUNT_USAGE_POPUP_WIDTH,
      triggerBounds: { x: 1320, y: 874, width: 90, height: 20 },
      zoom: 1,
    });
    assert.equal(quotaAt.x, 1440 - ACCOUNT_USAGE_POPUP_WIDTH - MACHINE_SUMMARY_EDGE_MARGIN_PX);
    assert.equal(quotaAt.y, 900 - STATUS_BAR_HEIGHT_PX - MACHINE_SUMMARY_STATUS_GAP_PX - 360);
  });
});
