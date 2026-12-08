// Pure GPUI-free Multi-Machine Summary model and bounded popup height estimator.
// Computes explicit pixel heights so `openOverlay({ kind: "popup" })` never collapses to 0px.

import {
  formatBytesCompact,
  formatBytesPair,
  formatNetPair,
} from "./telemetry-row.js";
import { hexAlpha } from "./color.js";
import { readyInk } from "./scale.js";
import { DEFAULT_LOCALE, t } from "./i18n.js";
import { normalizeStatus } from "./agent-status.js";
import { unreadBlockedAgents } from "./session-read.js";

export { hexAlpha };

export { formatNetPair };

// Ready green for the surface the host icon sits on (status bar chrome or popup popover).
export function resolveHostReadyColor(t, surfaceHex = null) {
  return readyInk(t, surfaceHex);
}

// Non-attention host health colors (ADR 0003 / CONTRIBUTING.md §4.3):
// never reuses live agent attention tokens (`working`, `blocked`, `done`).
export function resolveHostHealthColors(t, health, surfaceHex = null) {
  if (health === "ready") {
    const ready = resolveHostReadyColor(t, surfaceHex);
    return { icon: ready, badgeText: t.dim, badgeBg: null };
  }
  if (health === "unavailable") {
    const err = t.ansi1 ?? t.dim;
    return { icon: err, badgeText: err, badgeBg: hexAlpha(err, "22") };
  }
  return { icon: t.dim, badgeText: t.muted, badgeBg: hexAlpha(t.dim, "22") };
}

export const MACHINE_SUMMARY_POPUP_WIDTH = 380;
export const MACHINE_SUMMARY_POPUP_HEIGHT = 420;
export const MACHINE_SUMMARY_MIN_HEIGHT = 128;
export const MACHINE_SUMMARY_MAX_HEIGHT = 412;
export const STATUS_BAR_HEIGHT_PX = 28;
export const MACHINE_SUMMARY_STATUS_GAP_PX = 8;
export const MACHINE_SUMMARY_EDGE_MARGIN_PX = 12;

const POPUP_LAYOUT = Object.freeze({
  HEADER_HEIGHT: 44,
  BODY_PADDING_Y: 16,
  CARD_GAP: 8,
  READY_CARD_BASE_HEIGHT: 108,
  READY_CARD_EXTRA_LINE_HEIGHT: 18,
  DEGRADED_CARD_HEIGHT: 74,
  EMPTY_STATE_HEIGHT: 60,
  SLACK: 8,
});

function resolveAgentMachine(agent, spaceToMachine) {
  if (agent?.space && spaceToMachine.has(agent.space)) {
    return spaceToMachine.get(agent.space);
  }
  if (typeof agent?.address === "string") {
    const slash = agent.address.indexOf("/");
    if (slash > 0) return agent.address.slice(0, slash);
  }
  return null;
}

/**
 * Resolve the most urgent Needs you session target on a specific machine (`null` = local).
 * Needs you is Agent Status `blocked` (a raw `error` included) whose Session is not marked as
 * read, exactly what the `global.agents` chip counts (`unreadBlockedAgents`). Prefers
 * `pane.focus` when the blocked agent has a live pane, falling back to `agent.focus` for
 * Child Terminals or parked terminals.
 */
export function resolveMachineBlockedTarget({
  machine = null,
  agents = [],
  spaces = [],
  readStamps = null,
} = {}) {
  const targetKey = (machine ?? null) ?? "local";
  const spaceToMachine = new Map();
  for (const sp of Array.isArray(spaces) ? spaces : []) {
    if (sp?.id) spaceToMachine.set(sp.id, sp?.machine ?? null);
  }

  const blocked = [];
  for (const a of unreadBlockedAgents({ agents, spaces, readStamps })) {
    if (!a) continue;
    const m = resolveAgentMachine(a, spaceToMachine);
    if ((m ?? "local") !== targetKey) continue;
    blocked.push(a);
  }
  if (blocked.length === 0) return null;

  blocked.sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0));
  const urgent = blocked[0];
  const pane = typeof urgent.pane === "string" && urgent.pane.trim() ? urgent.pane.trim() : null;
  const terminal =
    typeof urgent.address === "string" && urgent.address.trim()
      ? urgent.address.trim()
      : typeof urgent.terminal === "string" && urgent.terminal.trim()
        ? urgent.terminal.trim()
        : null;
  if (!pane && !terminal) return null;

  return {
    kind: "focus-blocked",
    machine: machine ?? null,
    pane,
    terminal,
    command: pane ? "pane.focus" : "agent.focus",
    args: pane ? { pane } : { terminal },
  };
}

/**
 * Read the live window viewport size in window pixels from the ambient `window` global
 * (falling back to `herdrHost?.window?.()?.viewport_size?.()` when present), or null.
 */
export function readMachineSummaryViewport(root = globalThis, herdrHost = null) {
  try {
    const vp = root?.window?.viewport_size?.() ?? herdrHost?.window?.()?.viewport_size?.() ?? null;
    if (
      vp &&
      Number.isFinite(vp.width) &&
      vp.width > 0 &&
      Number.isFinite(vp.height) &&
      vp.height > 0
    ) {
      return { width: vp.width, height: vp.height };
    }
  } catch {}
  return null;
}

/**
 * Compute explicit window-pixel `{ x, y }` anchor placing the Machine Summary popup cleanly
 * above the 28px Status Bar with an 8px gap (`y = Math.max(12, vp.height - 28 - 8 - popupHeight)`
 * in logical pixels, scaled to window pixels by `zoom`).
 */
export function computeMachineSummaryAnchor({
  viewport = null,
  popupHeight = MACHINE_SUMMARY_POPUP_HEIGHT,
  popupWidth = MACHINE_SUMMARY_POPUP_WIDTH,
  triggerBounds = null,
  pointerPosition = null,
  sidebarWidth = null,
  zoom = 1,
} = {}) {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const safeHeight =
    Number.isFinite(popupHeight) && popupHeight > 0
      ? Math.round(popupHeight)
      : MACHINE_SUMMARY_POPUP_HEIGHT;
  const safeWidth =
    Number.isFinite(popupWidth) && popupWidth > 0
      ? Math.round(popupWidth)
      : MACHINE_SUMMARY_POPUP_WIDTH;
  const marginWin = Math.round(MACHINE_SUMMARY_EDGE_MARGIN_PX * scale);

  const hasViewport =
    viewport &&
    Number.isFinite(viewport.width) &&
    viewport.width > 0 &&
    Number.isFinite(viewport.height) &&
    viewport.height > 0;

  if (hasViewport) {
    const logicalVpHeight = viewport.height / scale;
    const logicalY = Math.max(
      MACHINE_SUMMARY_EDGE_MARGIN_PX,
      Math.round(
        logicalVpHeight - STATUS_BAR_HEIGHT_PX - MACHINE_SUMMARY_STATUS_GAP_PX - safeHeight,
      ),
    );
    const y = Math.round(logicalY * scale);

    const popupWinWidth = Math.round(safeWidth * scale);
    let rawX = marginWin;
    if (Number.isFinite(triggerBounds?.x)) {
      rawX = Math.round(triggerBounds.x);
    } else if (Number.isFinite(pointerPosition?.x)) {
      rawX = Math.round(pointerPosition.x);
    } else if (Number.isFinite(sidebarWidth) && sidebarWidth > 0) {
      rawX = Math.round((sidebarWidth + 14) * scale);
    }
    const maxX = Math.max(marginWin, Math.round(viewport.width - popupWinWidth - marginWin));
    const x = Math.max(marginWin, Math.min(rawX, maxX));
    return { x, y };
  }

  if (Number.isFinite(pointerPosition?.x) && Number.isFinite(pointerPosition?.y)) {
    return {
      x: Math.max(marginWin, Math.round(pointerPosition.x)),
      y: Math.max(
        marginWin,
        Math.round(pointerPosition.y - (safeHeight + MACHINE_SUMMARY_STATUS_GAP_PX) * scale),
      ),
    };
  }

  return null;
}

export function projectMachineSummary({
  machines = [],
  spaces = [],
  agents = [],
  telemetry = null,
  activeMachine = null,
  readStamps = null,
  locale = DEFAULT_LOCALE,
} = {}) {
  const layoutByKey = new Map();
  const machineList = [];
  const seen = new Set();

  const register = (machineName, layout) => {
    const m = machineName ?? null;
    const key = m ?? "local";
    if (!seen.has(key)) {
      seen.add(key);
      machineList.push(m);
    }
    if (layout === "ready" || layout === "loading" || layout === "unavailable") {
      layoutByKey.set(key, layout);
    }
  };

  for (const m of Array.isArray(machines) ? machines : []) {
    register(m?.name ?? null, m?.layout ?? "ready");
  }
  for (const sp of Array.isArray(spaces) ? spaces : []) {
    register(sp?.machine ?? null, layoutByKey.get((sp?.machine ?? null) ?? "local") ?? "ready");
  }
  if (machineList.length === 0) {
    register(null, "ready");
  }

  // Sort: local computer first, then remote hosts alphabetically
  machineList.sort((a, b) => {
    if (a === null && b === null) return 0;
    if (a === null) return -1;
    if (b === null) return 1;
    return a.localeCompare(b);
  });

  const spaceToMachine = new Map();
  const workspaceCountByKey = new Map();
  for (const sp of Array.isArray(spaces) ? spaces : []) {
    const m = sp?.machine ?? null;
    const key = m ?? "local";
    if (sp?.id) spaceToMachine.set(sp.id, m);
    workspaceCountByKey.set(key, (workspaceCountByKey.get(key) ?? 0) + 1);
  }

  const agentCountsByKey = new Map();
  let totalAgents = 0;
  let totalWorking = 0;
  let totalBlocked = 0;
  // Needs you counts what the Inbox and `global.agents` show: unread blocked Sessions.
  const unreadBlocked = new Set(unreadBlockedAgents({ agents, spaces, readStamps }));

  for (const a of Array.isArray(agents) ? agents : []) {
    if (!a) continue;
    const m = resolveAgentMachine(a, spaceToMachine);
    const key = m ?? "local";
    let counts = agentCountsByKey.get(key);
    if (!counts) {
      counts = { total: 0, working: 0, blocked: 0, done: 0 };
      agentCountsByKey.set(key, counts);
    }
    counts.total += 1;
    totalAgents += 1;
    const status = normalizeStatus(a.status);
    if (status === "working") {
      counts.working += 1;
      totalWorking += 1;
    } else if (status === "blocked") {
      if (unreadBlocked.has(a)) {
        counts.blocked += 1;
        totalBlocked += 1;
      }
    } else if (status === "done") {
      counts.done += 1;
    }
  }

  const telemetryMap = telemetry?.machines && typeof telemetry.machines === "object"
    ? telemetry.machines
    : {};

  let readyMachines = 0;
  const cards = machineList.map((machine) => {
    const key = machine ?? "local";
    const metrics = telemetryMap[key] ?? null;
    const health = layoutByKey.get(key) ?? metrics?.health ?? "ready";
    if (health === "ready") readyMachines += 1;

    const healthLabel =
      health === "ready"
        ? t(locale, "machine.health.ready")
        : health === "loading"
          ? t(locale, "machine.health.loading")
          : t(locale, "machine.health.offline");

    const cpuPct =
      Number.isFinite(metrics?.cpuPct)
        ? Math.max(0, Math.min(100, Math.round(metrics.cpuPct)))
        : null;
    const cpuText = cpuPct !== null ? `${cpuPct}%` : "—";

    const hasMem =
      Number.isFinite(metrics?.memUsedBytes) &&
      Number.isFinite(metrics?.memTotalBytes) &&
      metrics.memTotalBytes > 0;
    const memPct = hasMem
      ? Math.max(0, Math.min(100, Math.round((metrics.memUsedBytes / metrics.memTotalBytes) * 100)))
      : null;
    const memCritical = memPct !== null && memPct >= 85;
    const memText = hasMem ? formatBytesPair(metrics.memUsedBytes, metrics.memTotalBytes) : "—";

    const hasSwap =
      Number.isFinite(metrics?.swapUsedBytes) &&
      Number.isFinite(metrics?.swapTotalBytes) &&
      metrics.swapTotalBytes > 0;
    const swapText = hasSwap ? formatBytesPair(metrics.swapUsedBytes, metrics.swapTotalBytes) : null;

    const diskFree = Number.isFinite(metrics?.diskFreeBytes)
      ? formatBytesCompact(metrics.diskFreeBytes)
      : null;
    const diskText = diskFree ? t(locale, "machine.metric.diskFree", { free: diskFree }) : "—";

    const netText = formatNetPair(metrics?.netUpBps, metrics?.netDownBps);

    const ac = agentCountsByKey.get(key) ?? { total: 0, working: 0, blocked: 0, done: 0 };

    return {
      machine,
      key,
      name: machine ?? t(locale, "common.host.local"),
      isLocal: machine === null,
      isActive: (activeMachine ?? null) === machine,
      icon: machine ? "server" : "monitor",
      health,
      healthLabel,
      osLabel: typeof metrics?.osLabel === "string" && metrics.osLabel.trim() ? metrics.osLabel.trim() : null,
      cpuPct,
      cpuText,
      memPct,
      memCritical,
      memText: memText ?? "—",
      swapText,
      diskText,
      netText,
      workspaceCount: workspaceCountByKey.get(key) ?? 0,
      agentTotal: ac.total,
      agentWorking: ac.working,
      agentBlocked: ac.blocked,
      agentDone: ac.done,
      blockedTarget: resolveMachineBlockedTarget({ machine, agents, spaces, readStamps }),
    };
  });

  return {
    totalMachines: cards.length,
    readyMachines,
    totalAgents,
    totalWorking,
    totalBlocked,
    cards,
  };
}

export function estimateMachineSummaryHeight({ cards = [] } = {}) {
  const list = Array.isArray(cards) ? cards : [];
  if (list.length === 0) {
    return MACHINE_SUMMARY_MIN_HEIGHT;
  }

  let cardsHeight = 0;
  for (const card of list) {
    if (card?.health !== "ready") {
      cardsHeight += POPUP_LAYOUT.DEGRADED_CARD_HEIGHT;
    } else {
      const hasExtraRow = Boolean(card?.swapText || card?.netText);
      cardsHeight +=
        POPUP_LAYOUT.READY_CARD_BASE_HEIGHT +
        (hasExtraRow ? POPUP_LAYOUT.READY_CARD_EXTRA_LINE_HEIGHT : 0);
    }
  }
  const gapsHeight = Math.max(0, list.length - 1) * POPUP_LAYOUT.CARD_GAP;

  const estimatedPx =
    POPUP_LAYOUT.HEADER_HEIGHT +
    POPUP_LAYOUT.BODY_PADDING_Y +
    cardsHeight +
    gapsHeight +
    POPUP_LAYOUT.SLACK;

  return Math.min(
    MACHINE_SUMMARY_MAX_HEIGHT,
    Math.max(MACHINE_SUMMARY_MIN_HEIGHT, estimatedPx),
  );
}
