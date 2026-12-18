// Pure GPUI-free Canopy Telemetry Chip resolver and bar slot projector.
// Projects configured Left/Right chip arrays for both `arbor-pane` and `arbor-status`,
// collapses null/inapplicable chips cleanly to 0px, and tags narrow-pane truncation priority.
// Mirrored identically in arbor-pane/core/telemetry-row.js and arbor-status/core/telemetry-row.js.

import { isMarkedRead, sessionStateStamp, unreadBlockedAgents } from "./session-read.js";
import { isAttentionStatus, normalizeStatus, peekCorrectionFor, resolveAgentStatus } from "./agent-status.js";
import { normalizeCanopySettings } from "./canopy-schema.js";
import { telemetryGitPlaceKey } from "./telemetry-hub.js";
import { AGENT_PROGRAM_KEYS, normalizeAgentKey } from "./agent-transcripts.js";
import { DEFAULT_LOCALE, formatCount, t } from "./i18n.js";
import { paneAccount } from "./account-bridge.js";

export const NARROW_PANE_WIDTH_PX = 260;
// Account Bridge badge after the program name: its widest label before truncating, in a
// normal and a narrow pane header (CONTRIBUTING.md §4.3 geometry constant).
export const ACCOUNT_BADGE_MAX_WIDTH = Object.freeze({ wide: 140, narrow: 72 });

const STATUS_LABEL_KEYS = Object.freeze({
  blocked: "common.status.blocked",
  working: "common.status.working",
  done: "common.status.done",
});
const NARROW_KEEP_RIGHT_IDS = new Set(["pane.context", "pane.status"]);
// Every program with an Agent Transcript Adapter reports Account Usage. global.quota lists them
// in its short-prefix order (Claude, Agy, Codex); a program without a prefix shows its key last.
const QUOTA_SHORT_PREFIX = Object.freeze({
  claude: "Claude",
  antigravity: "Agy",
  codex: "Codex",
});
const quotaDisplayRank = (key) => {
  const rank = Object.keys(QUOTA_SHORT_PREFIX).indexOf(key);
  return rank < 0 ? Infinity : rank;
};
const QUOTA_PROVIDERS = Object.freeze([...AGENT_PROGRAM_KEYS].sort((a, b) => quotaDisplayRank(a) - quotaDisplayRank(b)));
const QUOTA_PROVIDER_SET = new Set(QUOTA_PROVIDERS);
// Herdr's built-in program icons, for a program descriptor that carries none. Multi-colour icons
// keep their own colours.
const UNTINTED_PROGRAM_ICONS = new Set(["antigravity"]);
const PROGRAM_ICON_FALLBACKS = Object.freeze(Object.fromEntries(
  AGENT_PROGRAM_KEYS.map((key) => [key, Object.freeze({ icon: `icons/${key}.svg`, tint: !UNTINTED_PROGRAM_ICONS.has(key) })]),
));

function resolveIdentityProgramIcon(program, programKey) {
  if (typeof program?.icon === "string" && program.icon.trim()) {
    return { icon: program.icon.trim(), tint: Boolean(program.tint) };
  }
  if (program?.shell === true) {
    return { icon: null, tint: false };
  }
  const fallback = programKey ? (PROGRAM_ICON_FALLBACKS[programKey] ?? null) : null;
  if (fallback) return fallback;
  return { icon: null, tint: false };
}

function validQuotaWindows(windows) {
  if (!Array.isArray(windows)) return [];
  const out = [];
  for (const w of windows) {
    if (!w || typeof w !== "object" || !Number.isFinite(w.usedPct)) continue;
    out.push({
      ...w,
      usedPct: Math.max(0, Math.min(100, Math.round(w.usedPct))),
    });
  }
  return out;
}

function pickQuotaWindows(providerKey, providerData, modelHint = null) {
  if (!providerData || providerData.status !== "ok") return [];
  if (providerKey === "antigravity" && Array.isArray(providerData.groups) && providerData.groups.length > 0) {
    const trimmedModel = typeof modelHint === "string" ? modelHint.trim() : "";
    const preferredGroupId = trimmedModel && !/gemini/i.test(trimmedModel) ? "3p" : "gemini";
    const preferred = providerData.groups.find((g) => g?.id === preferredGroupId);
    const preferredWindows = validQuotaWindows(preferred?.windows);
    if (preferredWindows.length > 0) return preferredWindows;
  }
  const direct = validQuotaWindows(providerData.windows);
  if (direct.length > 0) return direct;
  if (Array.isArray(providerData.groups)) {
    for (const g of providerData.groups) {
      const gw = validQuotaWindows(g?.windows);
      if (gw.length > 0) return gw;
    }
  }
  return [];
}

function formatQuotaWindowLabelled(w) {
  const label = (w.label || w.id || "").trim();
  return label ? `${label} ${w.usedPct}%` : `${w.usedPct}%`;
}

export function abbreviateHomePath(cwd, home = "") {
  if (typeof cwd !== "string" || !cwd.trim()) return "";
  const cleanCwd = cwd.trim().replace(/\/+$/, "") || "/";
  const cleanHome = typeof home === "string" ? home.trim().replace(/\/+$/, "") : "";
  if (cleanHome && cleanCwd === cleanHome) return "~";
  if (cleanHome && cleanCwd.startsWith(`${cleanHome}/`)) {
    return `~${cleanCwd.slice(cleanHome.length)}`;
  }
  return cleanCwd;
}

export function formatCompactDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return `${min}m${String(sec).padStart(2, "0")}s`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  return `${hr}h${String(remMin).padStart(2, "0")}m`;
}

export function formatCompactTokens(tokens) {
  if (!Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(Math.round(tokens));
}

export function formatBytesCompact(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return null;
  const gb = bytes / (1024 ** 3);
  if (gb >= 100) return `${Math.round(gb)}G`;
  if (gb >= 1) return `${Number(gb.toFixed(1))}G`;
  const mb = bytes / (1024 ** 2);
  if (mb >= 1) return `${Math.round(mb)}M`;
  const kb = bytes / 1024;
  return `${Math.round(kb)}K`;
}

export function formatRateCompact(bytesPerSec) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec < 0) return null;
  const mb = bytesPerSec / (1024 ** 2);
  if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
  const kb = bytesPerSec / 1024;
  return `${Math.round(kb)} KB/s`;
}

export function formatBytesPair(usedBytes, totalBytes) {
  if (!Number.isFinite(usedBytes) || !Number.isFinite(totalBytes) || totalBytes <= 0) {
    return null;
  }
  const used = formatBytesCompact(usedBytes);
  const total = formatBytesCompact(totalBytes);
  if (!used || !total) return null;
  if (used.endsWith("G") && total.endsWith("G")) {
    return `${used.slice(0, -1)}/${total}`;
  }
  return `${used}/${total}`;
}

export function formatNetPair(upBps, downBps) {
  if (!Number.isFinite(upBps) || !Number.isFinite(downBps)) return null;
  const up = formatRateCompact(upBps);
  const down = formatRateCompact(downBps);
  if (!up || !down) return null;
  if (up.endsWith(" KB/s") && down.endsWith(" KB/s")) {
    return `↑${up.slice(0, -" KB/s".length)} ↓${down}`;
  }
  return `↑${up} ↓${down}`;
}

export function formatShortcut(keys, mac = true) {
  if (typeof keys !== "string" || !keys.trim()) return "";
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"],
    ["alt", "alt"],
    ["option", "alt"],
    ["shift", "shift"],
    ["fn", "function"],
    ["cmd", "platform"],
    ["super", "platform"],
    ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([
    ...Object.entries(labels),
    ["escape", "Esc"],
    ["pageup", "Page Up"],
    ["pagedown", "Page Down"],
  ]);
  const lowerAscii = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

  return keys
    .split(/\p{White_Space}+/u)
    .filter(Boolean)
    .map((stroke) => {
      const parts = stroke.split("-");
      const held = new Set();
      let key;
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        const lower = lowerAscii(part);
        const mod = modifier.get(lower);
        if (mod) {
          held.add(mod);
        } else if (i === parts.length - 1) {
          if (/^[A-Z]$/.test(part)) held.add("shift");
          key = lower;
        } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
          key = "-";
          break;
        } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
          key = part;
          i += 1;
        } else {
          return stroke;
        }
      }
      // A modifier-only stroke presses the first held key in GPUI's priority order.
      if (key === undefined) {
        key = ["shift", "control", "alt", "platform", "function"].find((mod) => held.has(mod));
        if (key === undefined) return stroke;
        held.delete(key);
      }
      const first = [...key][0] ?? "";
      const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
      return [
        ...Object.keys(labels)
          .filter((mod) => held.has(mod))
          .map((mod) => labels[mod]),
        label,
      ].join(mac ? "" : " ");
    })
    .join(", ");
}

export function formatPaletteShortcut(keys = [], platform = "macos", locale = DEFAULT_LOCALE) {
  const suffix = t(locale, "telemetry.palette.commands");
  const binding = Array.isArray(keys)
    ? keys.find((k) => k?.section === "global" && k?.action === "app.palette")
    : null;
  if (!binding?.keys) return suffix;
  const formatted = formatShortcut(binding.keys, platform === "macos");
  return formatted ? `${formatted} ${suffix}` : suffix;
}

function cleanIdentityDetail(rawTitle, programName) {
  if (typeof rawTitle !== "string") return "";
  const cleaned = rawTitle.replace(/^[\s✳⠐⠂⠁⠃⠋⠙⠸⠴⠦⠇]+/, "").trim();
  if (!cleaned) return "";
  if (programName && cleaned.toLowerCase() === programName.toLowerCase()) return "";
  return cleaned;
}

function lookupGitForPane(pane, space, telemetry) {
  const gitMap = telemetry?.git;
  if (!gitMap || typeof gitMap !== "object") return null;
  const machine = space?.machine ?? null;
  const folder = pane?.cwd || space?.folder || "";
  if (!folder) return null;
  return gitMap[telemetryGitPlaceKey(machine, folder)] ?? null;
}

// The Agent Status a pane's chips show: its raw status, the Peek correction for its terminal, and
// whether its Session (tab) is marked as read. Read / unread is decided by `core/session-read.js`.
function resolvePaneAgentStatus(pane, tab, { agents = [], readStamps = null, peekFeedStatus = null } = {}) {
  const correction = peekCorrectionFor(peekFeedStatus, pane?.terminal);
  const sessionKey = tab?.id ?? pane?.tab ?? null;
  const agent = (Array.isArray(agents) ? agents : []).find(
    (a) => a && ((pane?.terminal && a.address === pane.terminal) || (pane?.pane && a.pane === pane.pane)),
  );
  const stamp = sessionStateStamp({ changedAt: tab?.changed_at, seq: agent?.seq });
  const markedRead = Boolean(sessionKey) && isMarkedRead(readStamps, sessionKey, stamp);
  return resolveAgentStatus(pane?.status, { correction, markedRead });
}

function resolvePaneChip(chipId, ctx) {
  const {
    pane,
    tab = null,
    terminal = null,
    space = null,
    home = "",
    telemetry = null,
    folderChipEnabled = false,
    now = Date.now(),
    locale = DEFAULT_LOCALE,
    accountState = null,
  } = ctx;
  if (!pane) return null;

  const machine = space?.machine ?? null;
  const agentMetrics = pane.terminal ? (telemetry?.agents?.[pane.terminal] ?? null) : null;
  const gitInfo = lookupGitForPane(pane, space, telemetry);

  switch (chipId) {
    case "pane.identity": {
      const program = pane.program ?? null;
      const programName = (program?.name || pane.mod || "").trim();
      const rawName = (pane.name || "").trim();
      const rawTitle = (pane.title || "").trim();
      const programKey = normalizeAgentKey(program, terminal?.app ?? null);
      const iconInfo = resolveIdentityProgramIcon(program, programKey);

      const shellFallback = t(locale, "telemetry.fallback.shell");
      if (program?.shell) {
        const detail = rawName && rawName.toLowerCase() !== programName.toLowerCase() ? rawName : "";
        const text =
          detail && programName ? `${programName} · ${detail}` : (rawName || programName || rawTitle || shellFallback);
        return {
          id: chipId,
          kind: "identity",
          program,
          programKey: programKey || null,
          programIcon: iconInfo.icon,
          programTint: iconInfo.tint,
          programName: programName || text,
          detail: detail || null,
          account: null,
          text,
          truncate: true,
          shrinkPriority: 2,
        };
      }

      // Account Bridge: the Account this agent session runs under, when an account manager says.
      const account = paneAccount(accountState, {
        machine,
        harnessId: programKey || null,
        pids: [terminal?.foreground?.pid, terminal?.pid],
        defaultLabel: t(locale, "telemetry.account.default"),
        ownerId: agentMetrics?.accountId ?? null,
      });

      const detail = cleanIdentityDetail(rawName || rawTitle, programName);
      const text = programName && detail
        ? `${programName} · ${detail}`
        : (programName || detail || shellFallback);
      return {
        id: chipId,
        kind: "identity",
        program,
        programKey: programKey || null,
        programIcon: iconInfo.icon,
        programTint: iconInfo.tint,
        programName: programName || text,
        detail: detail || null,
        account,
        text,
        truncate: true,
        shrinkPriority: 2,
      };
    }

    case "pane.branch": {
      const branch = (pane.branch || gitInfo?.branch || "").trim();
      if (branch) {
        const dirty = Boolean(gitInfo?.dirty);
        return {
          id: chipId,
          kind: "branch",
          branch,
          dirty,
          text: `⎇ ${branch}${dirty ? "*" : ""}`,
          truncate: true,
          shrinkPriority: 3,
        };
      }
      // Auto-fallback to abbreviated working folder outside Git when pane.folder is off
      if (!folderChipEnabled && pane.cwd) {
        const folderText = machine ? pane.cwd : abbreviateHomePath(pane.cwd, home);
        if (folderText) {
          return {
            id: chipId,
            kind: "folder",
            text: folderText,
            truncate: true,
            shrinkPriority: 1,
          };
        }
      }
      return null;
    }

    case "pane.folder": {
      if (!pane.cwd) return null;
      const folderText = machine ? pane.cwd : abbreviateHomePath(pane.cwd, home);
      if (!folderText) return null;
      return {
        id: chipId,
        kind: "folder",
        text: folderText,
        truncate: true,
        shrinkPriority: 1,
      };
    }

    case "pane.model": {
      const model = typeof agentMetrics?.model === "string" ? agentMetrics.model.trim() : "";
      if (!model) return null;
      const effort = typeof agentMetrics?.effort === "string" ? agentMetrics.effort.trim() : "";
      return {
        id: chipId,
        kind: "text",
        text: effort ? `${model} · ${effort}` : model,
        flexNone: true,
      };
    }

    case "pane.context": {
      if (!Number.isFinite(agentMetrics?.contextPct)) return null;
      const pct = Math.max(0, Math.min(100, Math.round(agentMetrics.contextPct)));
      return {
        id: chipId,
        kind: "context",
        pct,
        critical: pct >= 85,
        text: `ctx ${pct}%`,
        flexNone: true,
      };
    }

    case "pane.turn_time": {
      const parts = [];
      const turn = terminal?.report?.turn ?? terminal?.turn ?? agentMetrics?.turn;
      if (Number.isFinite(turn) && turn > 0) {
        parts.push(`t${Math.floor(turn)}`);
      }
      if (resolvePaneAgentStatus(pane, tab, ctx).status === "working" && Number.isFinite(tab?.working_since)) {
        const elapsed = formatCompactDuration(Math.max(0, now - tab.working_since));
        if (elapsed) parts.push(elapsed);
      }
      if (parts.length === 0) return null;
      return {
        id: chipId,
        kind: "text",
        text: parts.join(" · "),
        flexNone: true,
      };
    }

    case "pane.cost": {
      const parts = [];
      const tok = formatCompactTokens(agentMetrics?.totalTokens);
      if (tok) parts.push(tok);
      if (Number.isFinite(agentMetrics?.costUsd) && agentMetrics.costUsd >= 0) {
        parts.push(`~$${agentMetrics.costUsd.toFixed(2)}`);
      }
      if (parts.length === 0) return null;
      return {
        id: chipId,
        kind: "text",
        text: parts.join(" · "),
        flexNone: true,
      };
    }

    case "pane.proc": {
      const parts = [];
      if (Number.isFinite(agentMetrics?.procCpuPct) && agentMetrics.procCpuPct >= 0) {
        parts.push(`${agentMetrics.procCpuPct.toFixed(1)}%`);
      }
      if (Number.isFinite(agentMetrics?.procRssKb) && agentMetrics.procRssKb > 0) {
        const rss = formatBytesCompact(agentMetrics.procRssKb * 1024);
        if (rss) parts.push(rss);
      }
      if (parts.length === 0) return null;
      return {
        id: chipId,
        kind: "text",
        text: parts.join(" · "),
        flexNone: true,
      };
    }

    case "pane.quota": {
      if (pane.program?.shell === true) return null;
      const programKey = normalizeAgentKey(pane.program, terminal?.app ?? null);
      if (!QUOTA_PROVIDER_SET.has(programKey)) return null;

      const providerData = telemetry?.quotas?.[machine ?? "local"]?.providers?.[programKey] ?? null;
      if (providerData?.status === "ok") {
        const windows = pickQuotaWindows(programKey, providerData, agentMetrics?.model ?? null);
        if (windows.length > 0) {
          const text = windows.map(formatQuotaWindowLabelled).join(" · ");
          const critical = windows.some((w) => w.usedPct >= 85);
          return {
            id: "pane.quota",
            kind: "quota",
            provider: programKey,
            text,
            windows,
            critical,
            empty: false,
            flexNone: true,
          };
        }
      }
      return {
        id: "pane.quota",
        kind: "quota",
        provider: programKey,
        text: "—",
        windows: [],
        critical: false,
        empty: true,
        flexNone: true,
      };
    }

    case "pane.status": {
      const resolved = resolvePaneAgentStatus(pane, tab, ctx);
      if (!isAttentionStatus(resolved.status)) return null;
      return {
        id: chipId,
        kind: "status",
        status: resolved.status,
        token: resolved.token,
        text: t(locale, STATUS_LABEL_KEYS[resolved.status]),
        spin: resolved.status === "working",
        flexNone: true,
      };
    }

    default:
      return null;
  }
}

export function projectPaneHeaderRow({
  pane = null,
  tab = null,
  terminal = null,
  space = null,
  activeSpace = null,
  agents = [],
  spaces = [],
  readStamps = null,
  peekFeedStatus = null,
  machines = [],
  keys = [],
  platform = "macos",
  home = "",
  canopy = null,
  telemetry = null,
  widthPx = 0,
  now = Date.now(),
  locale = DEFAULT_LOCALE,
  accountState = null,
} = {}) {
  const cfg = normalizeCanopySettings(canopy).paneHeader;
  const allConfigured = new Set([...cfg.left, ...cfg.right]);
  const folderChipEnabled = allConfigured.has("pane.folder");
  const narrow = Number.isFinite(widthPx) && widthPx > 0 && widthPx < NARROW_PANE_WIDTH_PX;
  const effectiveSpace = space ?? activeSpace ?? null;

  const paneCtx = {
    pane,
    tab,
    terminal,
    space: effectiveSpace,
    home,
    telemetry,
    folderChipEnabled,
    agents,
    readStamps,
    peekFeedStatus,
    now,
    locale,
    accountState,
  };
  const globalCtx = {
    activeSpace: effectiveSpace,
    focusedPane: pane,
    agents,
    spaces,
    readStamps,
    machines,
    keys,
    platform,
    telemetry,
    locale,
  };

  const resolve = (id) =>
    id.startsWith("global.") ? resolveGlobalChip(id, globalCtx) : resolvePaneChip(id, paneCtx);

  const left = [];
  for (const id of cfg.left) {
    const chip = resolve(id);
    if (chip) left.push(chip);
  }

  let right = [];
  for (const id of cfg.right) {
    const chip = resolve(id);
    if (chip) right.push(chip);
  }

  if (narrow && right.length > 0) {
    right = right.filter((c) => NARROW_KEEP_RIGHT_IDS.has(c.id));
  }

  return {
    position: cfg.position,
    reveal: cfg.reveal,
    narrow,
    rightMaxWidthPct: 0.45,
    left,
    right,
  };
}

function resolveGlobalChip(chipId, ctx) {
  const {
    activeSpace = null,
    focusedPane = null,
    agents = [],
    spaces = [],
    readStamps = null,
    machines = [],
    keys = [],
    platform = "macos",
    telemetry = null,
    locale = DEFAULT_LOCALE,
  } = ctx;

  const machineName = activeSpace?.machine ?? null;
  const machineKey = machineName ?? "local";
  const machineMetrics = telemetry?.machines?.[machineKey] ?? null;

  switch (chipId) {
    case "global.host": {
      const mInfo = Array.isArray(machines)
        ? machines.find((m) => (m?.name ?? null) === machineName)
        : null;
      const health =
        mInfo?.layout === "loading" || mInfo?.layout === "unavailable" || mInfo?.layout === "ready"
          ? mInfo.layout
          : "ready";
      const badge =
        health === "loading"
          ? t(locale, "telemetry.host.badge.loading")
          : health === "unavailable"
            ? t(locale, "telemetry.host.badge.offline")
            : null;
      return {
        id: chipId,
        kind: "host",
        machine: machineName,
        icon: machineName ? "server" : "monitor",
        text: machineName ?? t(locale, "common.host.local"),
        health,
        badge,
        flexNone: true,
      };
    }

    case "global.cpu_ram": {
      if (!machineMetrics) return null;
      const parts = [];
      let cpuText = null;
      let ramText = null;
      if (Number.isFinite(machineMetrics.cpuPct)) {
        cpuText = `CPU ${Math.round(machineMetrics.cpuPct)}%`;
        parts.push(cpuText);
      }
      const hasMem =
        Number.isFinite(machineMetrics.memUsedBytes) &&
        Number.isFinite(machineMetrics.memTotalBytes) &&
        machineMetrics.memTotalBytes > 0;
      let memPct = null;
      if (hasMem) {
        const pair = formatBytesPair(machineMetrics.memUsedBytes, machineMetrics.memTotalBytes);
        if (pair) {
          ramText = `RAM ${pair}`;
          parts.push(ramText);
        }
        memPct = Math.max(
          0,
          Math.min(100, Math.round((machineMetrics.memUsedBytes / machineMetrics.memTotalBytes) * 100)),
        );
      }
      if (parts.length === 0) return null;
      return {
        id: chipId,
        kind: "cpu_ram",
        text: parts.join(" · "),
        cpuText,
        ramText,
        memPct,
        critical: memPct !== null && memPct >= 85,
        flexNone: true,
      };
    }

    case "global.disk": {
      if (!machineMetrics || !Number.isFinite(machineMetrics.diskFreeBytes)) return null;
      const free = formatBytesCompact(machineMetrics.diskFreeBytes);
      if (!free) return null;
      return {
        id: chipId,
        kind: "text",
        text: t(locale, "telemetry.diskFree", { free }),
        flexNone: true,
      };
    }

    case "global.net": {
      if (!machineMetrics) return null;
      const netLabel = formatNetPair(machineMetrics.netUpBps, machineMetrics.netDownBps);
      if (!netLabel) return null;
      return {
        id: chipId,
        kind: "text",
        text: netLabel,
        flexNone: true,
      };
    }

    case "global.git_sync": {
      const gitInfo = lookupGitForPane(focusedPane, activeSpace, telemetry);
      const branch = (focusedPane?.branch || activeSpace?.branch || gitInfo?.branch || "").trim();
      if (!branch) return null;
      const hasAb = Number.isFinite(gitInfo?.ahead) && Number.isFinite(gitInfo?.behind);
      const syncSuffix = hasAb ? ` ↑${gitInfo.ahead} ↓${gitInfo.behind}` : "";
      const dirtySuffix = gitInfo?.dirty ? "*" : "";
      return {
        id: chipId,
        kind: "git_sync",
        branch,
        ahead: hasAb ? gitInfo.ahead : null,
        behind: hasAb ? gitInfo.behind : null,
        dirty: Boolean(gitInfo?.dirty),
        text: `⎇ ${branch}${dirtySuffix}${syncSuffix}`,
        truncate: true,
      };
    }

    case "global.agents": {
      const list = Array.isArray(agents) ? agents : [];
      const total = list.length;
      const working = list.filter((a) => normalizeStatus(a?.status) === "working").length;
      // "Needs you" counts what the Inbox shows: blocked agents whose Session is not marked as read.
      const blockedList = unreadBlockedAgents({ agents: list, spaces, readStamps })
        .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
      const blocked = blockedList.length;
      const urgent = blockedList[0] ?? null;

      const summaryParts = [formatCount(locale, "telemetry.agents.total", total)];
      if (working > 0) summaryParts.push(t(locale, "telemetry.agents.working", { count: working }));
      const blockedText =
        blocked > 0 ? formatCount(locale, "telemetry.agents.blocked", blocked) : null;

      return {
        id: chipId,
        kind: "agents",
        total,
        working,
        blocked,
        text: summaryParts.join(" · "),
        blockedText,
        action:
          blocked > 0 && urgent
            ? { kind: "focus-blocked", pane: urgent.pane ?? null, terminal: urgent.address ?? null }
            : null,
        flexNone: true,
      };
    }

    case "global.palette": {
      return {
        id: chipId,
        kind: "palette",
        text: formatPaletteShortcut(keys, platform, locale),
        action: { kind: "palette" },
        flexNone: true,
      };
    }

    case "global.quota": {
      const quotaProviders = telemetry?.quotas?.[machineKey]?.providers ?? null;
      const activeProviders = [];
      for (const providerKey of QUOTA_PROVIDERS) {
        const pData = quotaProviders?.[providerKey] ?? null;
        if (pData?.status !== "ok") continue;
        const windows = pickQuotaWindows(providerKey, pData, null);
        if (windows.length === 0) continue;
        activeProviders.push({
          provider: providerKey,
          short: QUOTA_SHORT_PREFIX[providerKey] ?? providerKey,
          windows,
        });
      }

      let text;
      if (activeProviders.length === 0) {
        text = t(locale, "telemetry.quota.empty");
      } else if (activeProviders.length === 1) {
        const p = activeProviders[0];
        text = `${p.short} ${p.windows.map(formatQuotaWindowLabelled).join(" · ")}`;
      } else {
        text = activeProviders
          .map((p) => `${p.short} ${p.windows.map((w) => `${w.usedPct}%`).join("·")}`)
          .join(" · ");
      }

      const critical = activeProviders.some((p) => p.windows.some((w) => w.usedPct >= 85));
      return {
        id: "global.quota",
        kind: "global_quota",
        text,
        critical,
        empty: activeProviders.length === 0,
        activeCount: activeProviders.length,
        action: { kind: "account-usage" },
        flexNone: true,
      };
    }

    default:
      return null;
  }
}

export function projectStatusBarRow({
  activeSpace = null,
  focusedPane = null,
  focusedTab = null,
  focusedTerminal = null,
  agents = [],
  spaces = [],
  readStamps = null,
  peekFeedStatus = null,
  machines = [],
  keys = [],
  platform = "macos",
  home = "",
  canopy = null,
  telemetry = null,
  now = Date.now(),
  locale = DEFAULT_LOCALE,
} = {}) {
  const cfg = normalizeCanopySettings(canopy).statusBar;
  const allConfigured = new Set([...cfg.left, ...cfg.right]);
  const folderChipEnabled = allConfigured.has("pane.folder");

  const globalCtx = {
    activeSpace,
    focusedPane,
    agents,
    spaces,
    readStamps,
    machines,
    keys,
    platform,
    telemetry,
    locale,
  };
  const paneCtx = {
    pane: focusedPane,
    tab: focusedTab,
    terminal: focusedTerminal,
    space: activeSpace,
    home,
    telemetry,
    folderChipEnabled,
    agents,
    readStamps,
    peekFeedStatus,
    now,
    locale,
  };

  const resolve = (id) =>
    id.startsWith("global.") ? resolveGlobalChip(id, globalCtx) : resolvePaneChip(id, paneCtx);

  const left = [];
  for (const id of cfg.left) {
    const chip = resolve(id);
    if (chip) left.push(chip);
  }

  const right = [];
  for (const id of cfg.right) {
    const chip = resolve(id);
    if (chip) right.push(chip);
  }

  return {
    visible: cfg.visible,
    left,
    right,
  };
}
