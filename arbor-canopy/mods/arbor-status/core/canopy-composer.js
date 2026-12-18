// Pure GPUI-free Canopy interactive bar composer model.
// Holds unified 18-detector catalog metadata, 3-bucket tray projection, presets,
// cross-bar toggle/reorder/move/place/remove transforms, zoom-normalized 4-zone +
// drop-to-remove hit testing, and miniature preview projection.

import {
  CANOPY_ALL_CHIP_IDS,
  CANOPY_PANE_CHIP_IDS,
  CANOPY_PRESETS,
  CANOPY_STATUS_CHIP_IDS,
  mergeCanopySettings,
  normalizeCanopySettings,
} from "./canopy-schema.js";
import { DEFAULT_LOCALE, normalizeLocale, t } from "./i18n.js";

const ALL_CHIP_SET = new Set(CANOPY_ALL_CHIP_IDS);
const PANE_CHIP_SET = new Set(CANOPY_PANE_CHIP_IDS);
const STATUS_CHIP_SET = new Set(CANOPY_STATUS_CHIP_IDS);

export const CANOPY_DRAG_THRESHOLD_PX = 4;
const ESTIMATED_ROW_HEIGHT_PX = 30;
const ESTIMATED_ZONE_HEADER_PX = 26;
const DROP_CANCEL_MARGIN_PX = 28;
const BAR_GAP_SLOP_X_PX = 10;

export const CANOPY_TRAY_GROUPS = Object.freeze([
  Object.freeze({
    id: "agent",
    labelKey: "canopy.group.agent",
    chipIds: Object.freeze([
      "pane.identity",
      "pane.status",
      "pane.model",
      "pane.context",
      "pane.turn_time",
      "pane.cost",
      "pane.quota",
      "pane.proc",
    ]),
  }),
  Object.freeze({
    id: "git",
    labelKey: "canopy.group.git",
    chipIds: Object.freeze(["pane.branch", "global.git_sync", "pane.folder"]),
  }),
  Object.freeze({
    id: "host",
    labelKey: "canopy.group.host",
    chipIds: Object.freeze([
      "global.host",
      "global.cpu_ram",
      "global.disk",
      "global.net",
      "global.agents",
      "global.quota",
      "global.palette",
    ]),
  }),
]);

const CANOPY_CHIP_SPECS = Object.freeze({
  "pane.identity": Object.freeze({
    id: "pane.identity",
    group: "agent",
    labelKey: "canopy.chip.pane.identity.label",
    sampleKey: "canopy.chip.pane.identity.sample",
    shortSampleKey: "canopy.chip.pane.identity.shortSample",
    scope: "pane",
    defaultBar: "paneHeader",
    defaultPaneZone: "left",
    defaultStatusZone: "left",
    previewKind: "identity",
  }),
  "pane.branch": Object.freeze({
    id: "pane.branch",
    group: "git",
    labelKey: "canopy.chip.pane.branch.label",
    sample: "⎇ feat/oauth*",
    shortSample: "⎇ feat/oauth*",
    scope: "pane",
    defaultBar: "paneHeader",
    defaultPaneZone: "left",
    defaultStatusZone: "left",
    previewKind: "branch",
  }),
  "pane.folder": Object.freeze({
    id: "pane.folder",
    group: "git",
    labelKey: "canopy.chip.pane.folder.label",
    sample: "~/Projects/herdr-cloud",
    shortSample: "~/Projects/api",
    scope: "pane",
    defaultBar: "paneHeader",
    defaultPaneZone: "left",
    defaultStatusZone: "left",
    previewKind: "folder",
  }),
  "pane.model": Object.freeze({
    id: "pane.model",
    group: "agent",
    labelKey: "canopy.chip.pane.model.label",
    sample: "Opus 4.6 · high",
    shortSample: "Opus 4.6 · high",
    scope: "pane",
    defaultBar: "paneHeader",
    defaultPaneZone: "right",
    defaultStatusZone: "right",
    previewKind: "text",
  }),
  "pane.context": Object.freeze({
    id: "pane.context",
    group: "agent",
    labelKey: "canopy.chip.pane.context.label",
    sample: "ctx 62%",
    shortSample: "ctx 62%",
    scope: "pane",
    defaultBar: "paneHeader",
    defaultPaneZone: "right",
    defaultStatusZone: "right",
    previewKind: "context",
    previewPct: 62,
  }),
  "pane.turn_time": Object.freeze({
    id: "pane.turn_time",
    group: "agent",
    labelKey: "canopy.chip.pane.turn_time.label",
    sample: "t9 · 4m12s",
    shortSample: "t9 · 4m12s",
    scope: "pane",
    defaultBar: "paneHeader",
    defaultPaneZone: "right",
    defaultStatusZone: "right",
    previewKind: "text",
  }),
  "pane.cost": Object.freeze({
    id: "pane.cost",
    group: "agent",
    labelKey: "canopy.chip.pane.cost.label",
    sample: "148k · ~$0.48",
    shortSample: "148k · ~$0.48",
    scope: "pane",
    defaultBar: "paneHeader",
    defaultPaneZone: "right",
    defaultStatusZone: "right",
    previewKind: "text",
  }),
  "pane.proc": Object.freeze({
    id: "pane.proc",
    group: "agent",
    labelKey: "canopy.chip.pane.proc.label",
    sample: "3.2% · 410M",
    shortSample: "3.2% · 410M",
    scope: "pane",
    defaultBar: "paneHeader",
    defaultPaneZone: "right",
    defaultStatusZone: "right",
    previewKind: "text",
  }),
  "pane.quota": Object.freeze({
    id: "pane.quota",
    group: "agent",
    labelKey: "canopy.chip.pane.quota.label",
    sample: "5h 12% · 7d 38%",
    shortSample: "5h 12% · 7d 38%",
    scope: "pane",
    defaultBar: "paneHeader",
    defaultPaneZone: "right",
    defaultStatusZone: "right",
    previewKind: "text",
  }),
  "pane.status": Object.freeze({
    id: "pane.status",
    group: "agent",
    labelKey: "canopy.chip.pane.status.label",
    sampleKey: "canopy.chip.pane.status.sample",
    shortSampleKey: "canopy.chip.pane.status.sample",
    scope: "pane",
    defaultBar: "paneHeader",
    defaultPaneZone: "right",
    defaultStatusZone: "right",
    previewKind: "status",
  }),
  "global.host": Object.freeze({
    id: "global.host",
    group: "host",
    labelKey: "canopy.chip.global.host.label",
    sampleKey: "canopy.chip.global.host.sample",
    shortSampleKey: "canopy.chip.global.host.sample",
    scope: "global",
    defaultBar: "statusBar",
    defaultPaneZone: "left",
    defaultStatusZone: "left",
    previewKind: "host",
  }),
  "global.cpu_ram": Object.freeze({
    id: "global.cpu_ram",
    group: "host",
    labelKey: "canopy.chip.global.cpu_ram.label",
    sample: "CPU 18% · RAM 14.2/32G",
    shortSample: "CPU 18% · 14.2/32G",
    scope: "global",
    defaultBar: "statusBar",
    defaultPaneZone: "left",
    defaultStatusZone: "left",
    previewKind: "text",
  }),
  "global.disk": Object.freeze({
    id: "global.disk",
    group: "host",
    labelKey: "canopy.chip.global.disk.label",
    sampleKey: "canopy.chip.global.disk.sample",
    shortSampleKey: "canopy.chip.global.disk.sample",
    scope: "global",
    defaultBar: "statusBar",
    defaultPaneZone: "left",
    defaultStatusZone: "left",
    previewKind: "text",
  }),
  "global.net": Object.freeze({
    id: "global.net",
    group: "host",
    labelKey: "canopy.chip.global.net.label",
    sample: "↑12 ↓140 KB/s",
    shortSample: "↑12 ↓140 KB/s",
    scope: "global",
    defaultBar: "statusBar",
    defaultPaneZone: "left",
    defaultStatusZone: "left",
    previewKind: "text",
  }),
  "global.git_sync": Object.freeze({
    id: "global.git_sync",
    group: "git",
    labelKey: "canopy.chip.global.git_sync.label",
    sample: "⎇ feat/oauth ↑3 ↓0",
    shortSample: "⎇ feat/oauth ↑3 ↓0",
    scope: "global",
    defaultBar: "statusBar",
    defaultPaneZone: "left",
    defaultStatusZone: "left",
    previewKind: "branch",
  }),
  "global.agents": Object.freeze({
    id: "global.agents",
    group: "host",
    labelKey: "canopy.chip.global.agents.label",
    sampleKey: "canopy.chip.global.agents.sample",
    shortSampleKey: "canopy.chip.global.agents.shortSample",
    scope: "global",
    defaultBar: "statusBar",
    defaultPaneZone: "right",
    defaultStatusZone: "right",
    previewKind: "agents",
  }),
  "global.palette": Object.freeze({
    id: "global.palette",
    group: "host",
    labelKey: "canopy.chip.global.palette.label",
    sampleKey: "canopy.chip.global.palette.sample",
    shortSampleKey: "canopy.chip.global.palette.sample",
    scope: "global",
    defaultBar: "statusBar",
    defaultPaneZone: "right",
    defaultStatusZone: "right",
    previewKind: "palette",
  }),
  "global.quota": Object.freeze({
    id: "global.quota",
    group: "host",
    labelKey: "canopy.chip.global.quota.label",
    sample: "Claude 0%·6% · Agy 4%·20%",
    shortSample: "Claude 0%·6% · Agy 4%·20%",
    scope: "global",
    defaultBar: "statusBar",
    defaultPaneZone: "right",
    defaultStatusZone: "right",
    previewKind: "text",
  }),
});

function localizeChipSpec(spec, locale = DEFAULT_LOCALE) {
  if (!spec) return null;
  const resolvedLocale = normalizeLocale(locale);
  const out = {
    id: spec.id,
    group: spec.group,
    label: t(resolvedLocale, spec.labelKey),
    sample: spec.sampleKey ? t(resolvedLocale, spec.sampleKey) : spec.sample,
    shortSample: spec.shortSampleKey ? t(resolvedLocale, spec.shortSampleKey) : spec.shortSample,
    scope: spec.scope,
    defaultBar: spec.defaultBar,
    defaultPaneZone: spec.defaultPaneZone,
    defaultStatusZone: spec.defaultStatusZone,
    previewKind: spec.previewKind,
  };
  if (spec.previewPct !== undefined) {
    out.previewPct = spec.previewPct;
  }
  return out;
}

export const CANOPY_CHIP_META = Object.freeze(
  Object.fromEntries(
    Object.entries(CANOPY_CHIP_SPECS).map(([id, spec]) => [
      id,
      Object.freeze(localizeChipSpec(spec, DEFAULT_LOCALE)),
    ]),
  ),
);

function isValidBar(bar) {
  return bar === "paneHeader" || bar === "statusBar";
}

function isValidZone(zone) {
  return zone === "left" || zone === "right";
}

function allowedSetForBar(bar) {
  return bar === "paneHeader" ? PANE_CHIP_SET : bar === "statusBar" ? STATUS_CHIP_SET : null;
}

function defaultZoneForBar(meta, bar) {
  return bar === "paneHeader" ? meta.defaultPaneZone : meta.defaultStatusZone;
}

function barContainsChip(canopy, bar, chipId) {
  return canopy[bar].left.includes(chipId) || canopy[bar].right.includes(chipId);
}

function arraysEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function getChipMeta(chipId, locale = DEFAULT_LOCALE) {
  if (typeof chipId !== "string") return null;
  return localizeChipSpec(CANOPY_CHIP_SPECS[chipId] ?? null, locale);
}

export function getEligibleChipsForBar(bar, locale = DEFAULT_LOCALE) {
  const ids =
    bar === "paneHeader"
      ? CANOPY_PANE_CHIP_IDS
      : bar === "statusBar"
        ? CANOPY_STATUS_CHIP_IDS
        : [];
  return ids.map((id) => getChipMeta(id, locale)).filter(Boolean);
}

export function buildUnifiedDetectorTray(canopy, locale = DEFAULT_LOCALE) {
  const normalized = normalizeCanopySettings(canopy);
  const resolvedLocale = normalizeLocale(locale);
  const paneSet = new Set([...normalized.paneHeader.left, ...normalized.paneHeader.right]);
  const statusSet = new Set([...normalized.statusBar.left, ...normalized.statusBar.right]);

  return CANOPY_TRAY_GROUPS.map((group) => ({
    id: group.id,
    label: t(resolvedLocale, group.labelKey),
    items: group.chipIds
      .map((id) => getChipMeta(id, resolvedLocale))
      .filter(Boolean)
      .map((meta) => {
        const onPane = paneSet.has(meta.id);
        const onStatus = statusSet.has(meta.id);
        const placement = onPane && onStatus ? "both" : onPane ? "pane" : onStatus ? "status" : null;
        return {
          ...meta,
          onPane,
          onStatus,
          placement,
        };
      }),
  }));
}

export function resolveTrayQuickToggle(canopy, chipId) {
  if (!ALL_CHIP_SET.has(chipId)) return null;
  const normalized = normalizeCanopySettings(canopy);
  const meta = CANOPY_CHIP_META[chipId];
  if (!meta) return null;
  const onPane = barContainsChip(normalized, "paneHeader", chipId);
  const onStatus = barContainsChip(normalized, "statusBar", chipId);

  const targetBar =
    onPane && !onStatus
      ? "statusBar"
      : !onPane && onStatus
        ? "paneHeader"
        : meta.defaultBar;

  if (barContainsChip(normalized, targetBar, chipId)) {
    return { action: "remove", bar: targetBar, zone: null, chipId };
  }
  return {
    action: "place",
    bar: targetBar,
    zone: defaultZoneForBar(meta, targetBar),
    chipId,
  };
}

export function buildZoneChecklist(canopy, bar, rememberedZones = null, locale = DEFAULT_LOCALE) {
  if (!isValidBar(bar)) return { left: [], right: [] };
  const normalized = normalizeCanopySettings(canopy);
  const barCfg = normalized[bar];
  const enabledLeft = barCfg.left;
  const enabledRight = barCfg.right;
  const enabledSet = new Set([...enabledLeft, ...enabledRight]);

  const toRow = (id, zone, enabled, orderIndex, enabledCount) => {
    const meta = getChipMeta(id, locale);
    if (!meta) return null;
    return {
      id: meta.id,
      label: meta.label,
      sample: meta.sample,
      shortSample: meta.shortSample,
      scope: meta.scope,
      focusedPane: bar === "statusBar" && meta.scope === "pane",
      enabled,
      zone,
      orderIndex,
      canMoveUp: enabled && orderIndex > 0,
      canMoveDown: enabled && orderIndex >= 0 && orderIndex < enabledCount - 1,
    };
  };

  const left = [];
  const right = [];

  enabledLeft.forEach((id, idx) => {
    const row = toRow(id, "left", true, idx, enabledLeft.length);
    if (row) left.push(row);
  });
  enabledRight.forEach((id, idx) => {
    const row = toRow(id, "right", true, idx, enabledRight.length);
    if (row) right.push(row);
  });

  for (const meta of getEligibleChipsForBar(bar, locale)) {
    if (enabledSet.has(meta.id)) continue;
    const remembered =
      rememberedZones instanceof Map
        ? rememberedZones.get(`${bar}:${meta.id}`)
        : rememberedZones?.[`${bar}:${meta.id}`];
    const homeZone = isValidZone(remembered) ? remembered : defaultZoneForBar(meta, bar);
    const row = toRow(meta.id, homeZone, false, -1, 0);
    if (!row) continue;
    if (homeZone === "left") left.push(row);
    else right.push(row);
  }

  return { left, right };
}

export function toggleCanopyChip(canopy, { bar, zone = null, chipId, enabled = undefined } = {}) {
  const cur = normalizeCanopySettings(canopy);
  if (!isValidBar(bar)) return cur;
  const allowed = allowedSetForBar(bar);
  if (!allowed || !allowed.has(chipId)) return cur;

  const barCfg = cur[bar];
  const inLeft = barCfg.left.includes(chipId);
  const inRight = barCfg.right.includes(chipId);
  const isCurrentlyEnabled = inLeft || inRight;
  const wantEnabled = typeof enabled === "boolean" ? enabled : !isCurrentlyEnabled;

  const nextLeft = barCfg.left.filter((id) => id !== chipId);
  const nextRight = barCfg.right.filter((id) => id !== chipId);

  if (wantEnabled) {
    const meta = CANOPY_CHIP_META[chipId];
    const targetZone = isValidZone(zone)
      ? zone
      : inLeft
        ? "left"
        : inRight
          ? "right"
          : defaultZoneForBar(meta, bar);
    if (targetZone === "left") nextLeft.push(chipId);
    else nextRight.push(chipId);
  }

  return normalizeCanopySettings({
    ...cur,
    [bar]: {
      ...barCfg,
      left: nextLeft,
      right: nextRight,
    },
  });
}

export function placeCanopyChip(canopy, { bar, zone = null, chipId, slotIndex = null } = {}) {
  const cur = normalizeCanopySettings(canopy);
  if (!isValidBar(bar) || !ALL_CHIP_SET.has(chipId)) return cur;
  const meta = CANOPY_CHIP_META[chipId];
  const targetZone = isValidZone(zone) ? zone : defaultZoneForBar(meta, bar);
  return moveCanopyChipToSlot(cur, {
    bar,
    chipId,
    targetZone,
    slotIndex,
  });
}

export function removeCanopyChip(canopy, { bar, chipId } = {}) {
  const cur = normalizeCanopySettings(canopy);
  if (!isValidBar(bar) || typeof chipId !== "string") return cur;
  const barCfg = cur[bar];
  const nextLeft = barCfg.left.filter((id) => id !== chipId);
  const nextRight = barCfg.right.filter((id) => id !== chipId);
  if (nextLeft.length === barCfg.left.length && nextRight.length === barCfg.right.length) {
    return cur;
  }
  return normalizeCanopySettings({
    ...cur,
    [bar]: {
      ...barCfg,
      left: nextLeft,
      right: nextRight,
    },
  });
}

export function moveCanopyChipAcrossBars(
  canopy,
  { fromBar, chipId, toBar, toZone, slotIndex = null } = {},
) {
  const cur = normalizeCanopySettings(canopy);
  if (!isValidBar(fromBar) || !isValidBar(toBar) || !isValidZone(toZone) || !ALL_CHIP_SET.has(chipId)) {
    return cur;
  }
  if (fromBar === toBar) {
    return moveCanopyChipToSlot(cur, {
      bar: toBar,
      chipId,
      targetZone: toZone,
      slotIndex,
    });
  }
  const withoutSource = removeCanopyChip(cur, { bar: fromBar, chipId });
  return placeCanopyChip(withoutSource, {
    bar: toBar,
    zone: toZone,
    chipId,
    slotIndex,
  });
}

export function applyCanopyPreset(canopy, presetKey) {
  const cur = normalizeCanopySettings(canopy);
  const preset = typeof presetKey === "string" ? CANOPY_PRESETS[presetKey] : null;
  if (!preset) return cur;
  return mergeCanopySettings(cur, preset);
}

export function detectCanopyPreset(canopy) {
  const cur = normalizeCanopySettings(canopy);
  for (const [key, preset] of Object.entries(CANOPY_PRESETS)) {
    if (
      cur.paneHeader.reveal === preset.paneHeader.reveal &&
      cur.statusBar.visible === preset.statusBar.visible &&
      arraysEqual(cur.paneHeader.left, preset.paneHeader.left) &&
      arraysEqual(cur.paneHeader.right, preset.paneHeader.right) &&
      arraysEqual(cur.statusBar.left, preset.statusBar.left) &&
      arraysEqual(cur.statusBar.right, preset.statusBar.right)
    ) {
      return key;
    }
  }
  return null;
}

export function buildCanopyPreviewStrip(canopy, bar, locale = DEFAULT_LOCALE) {
  const normalized = normalizeCanopySettings(canopy);
  if (!isValidBar(bar)) return { left: [], right: [] };
  const barCfg = normalized[bar];
  const mapChips = (ids) =>
    ids
      .map((id) => getChipMeta(id, locale))
      .filter(Boolean)
      .map((meta) => ({
        id: meta.id,
        label: meta.label,
        text: meta.shortSample,
        sample: meta.sample,
        kind: meta.previewKind,
        pct: meta.previewPct ?? null,
        focusedPane: bar === "statusBar" && meta.scope === "pane",
      }));

  if (bar === "paneHeader") {
    return {
      bar,
      position: barCfg.position,
      reveal: barCfg.reveal,
      left: mapChips(barCfg.left),
      right: mapChips(barCfg.right),
    };
  }
  return {
    bar,
    visible: barCfg.visible,
    left: mapChips(barCfg.left),
    right: mapChips(barCfg.right),
  };
}

export function stepCanopyChip(canopy, { bar, zone, chipId, delta = 0 } = {}) {
  const cur = normalizeCanopySettings(canopy);
  if (!isValidBar(bar) || !isValidZone(zone)) return cur;
  const list = [...cur[bar][zone]];
  const idx = list.indexOf(chipId);
  if (idx < 0 || !Number.isFinite(delta) || delta === 0) return cur;
  const nextIdx = Math.max(0, Math.min(list.length - 1, idx + Math.trunc(delta)));
  if (nextIdx === idx) return cur;
  list.splice(idx, 1);
  list.splice(nextIdx, 0, chipId);
  return normalizeCanopySettings({
    ...cur,
    [bar]: {
      ...cur[bar],
      [zone]: list,
    },
  });
}

export function moveCanopyChipToZone(canopy, { bar, chipId, targetZone, targetIndex = null } = {}) {
  const cur = normalizeCanopySettings(canopy);
  if (!isValidBar(bar) || !isValidZone(targetZone)) return cur;
  const allowed = allowedSetForBar(bar);
  if (!allowed || !allowed.has(chipId)) return cur;

  const nextLeft = cur[bar].left.filter((id) => id !== chipId);
  const nextRight = cur[bar].right.filter((id) => id !== chipId);
  const targetList = targetZone === "left" ? nextLeft : nextRight;
  const insertIdx =
    Number.isFinite(targetIndex)
      ? Math.max(0, Math.min(targetList.length, Math.trunc(targetIndex)))
      : targetList.length;
  targetList.splice(insertIdx, 0, chipId);

  return normalizeCanopySettings({
    ...cur,
    [bar]: {
      ...cur[bar],
      left: nextLeft,
      right: nextRight,
    },
  });
}

export function moveCanopyChipToSlot(canopy, { bar, chipId, targetZone, slotIndex = null } = {}) {
  const cur = normalizeCanopySettings(canopy);
  if (!isValidBar(bar) || !isValidZone(targetZone)) return cur;
  const allowed = allowedSetForBar(bar);
  if (!allowed || !allowed.has(chipId)) return cur;

  const prevTargetList = cur[bar][targetZone];
  const fromIdx = prevTargetList.indexOf(chipId);
  const rawSlot = Number.isFinite(slotIndex)
    ? Math.max(0, Math.min(prevTargetList.length, Math.trunc(slotIndex)))
    : prevTargetList.length;

  let adjustedIdx = rawSlot;
  if (fromIdx >= 0 && fromIdx < rawSlot) {
    adjustedIdx = Math.max(0, rawSlot - 1);
  }

  return moveCanopyChipToZone(cur, {
    bar,
    chipId,
    targetZone,
    targetIndex: adjustedIdx,
  });
}

function safeZoom(zoom) {
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

export function normalizePointForZoom(point, zoom = 1) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  const z = safeZoom(zoom);
  return { x: point.x / z, y: point.y / z };
}

export function normalizeBoundsForZoom(bounds, zoom = 1) {
  if (
    !bounds ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height)
  ) {
    return null;
  }
  const z = safeZoom(zoom);
  return {
    x: bounds.x / z,
    y: bounds.y / z,
    width: bounds.width / z,
    height: bounds.height / z,
  };
}

export function hasExceededDragThreshold(startPos, currentPos, thresholdPx = CANOPY_DRAG_THRESHOLD_PX) {
  if (!startPos || !currentPos) return false;
  const dx = currentPos.x - startPos.x;
  const dy = currentPos.y - startPos.y;
  return Math.hypot(dx, dy) >= thresholdPx;
}

function pointInRect(point, rect, padX = 0, padY = 0) {
  if (!rect) return false;
  return (
    point.x >= rect.x - padX &&
    point.x <= rect.x + rect.width + padX &&
    point.y >= rect.y - padY &&
    point.y <= rect.y + rect.height + padY
  );
}

function resolveHorizontalChipSlot(ids, bar, targetZone, pointer, chipBounds) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  let slotIndex = ids.length;
  for (let i = 0; i < ids.length; i += 1) {
    const rect = chipBounds?.[`${bar}:${targetZone}:${ids[i]}`] ?? null;
    if (!rect) continue;
    if (pointer.y < rect.y) {
      slotIndex = i;
      break;
    }
    if (pointer.y <= rect.y + rect.height && pointer.x < rect.x + rect.width / 2) {
      slotIndex = i;
      break;
    }
  }
  return slotIndex;
}

const UNIFIED_ZONES = Object.freeze([
  Object.freeze({ key: "paneHeader:left", bar: "paneHeader", zone: "left" }),
  Object.freeze({ key: "paneHeader:right", bar: "paneHeader", zone: "right" }),
  Object.freeze({ key: "statusBar:left", bar: "statusBar", zone: "left" }),
  Object.freeze({ key: "statusBar:right", bar: "statusBar", zone: "right" }),
]);

export function resolveUnifiedCanopyDropTarget({
  source = "bar",
  canopy,
  pointer,
  zones = null,
  chipBounds = null,
  removeBounds = null,
} = {}) {
  if (!pointer || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) {
    return null;
  }
  const normalized = normalizeCanopySettings(canopy);

  // 1. Direct hit on any of the 4 live drop zones
  if (zones && typeof zones === "object") {
    for (const entry of UNIFIED_ZONES) {
      const rect = zones[entry.key] ?? null;
      if (pointInRect(pointer, rect, 2, 2)) {
        const ids = normalized[entry.bar][entry.zone];
        const slotIndex = resolveHorizontalChipSlot(ids, entry.bar, entry.zone, pointer, chipBounds);
        return { kind: "zone", bar: entry.bar, targetZone: entry.zone, slotIndex };
      }
    }

    // 2. Gap fallback between left & right zones on the same bar (vertically stacked or side-by-side)
    for (const bar of ["paneHeader", "statusBar"]) {
      const leftRect = zones[`${bar}:left`] ?? null;
      const rightRect = zones[`${bar}:right`] ?? null;
      if (!leftRect || !rightRect) continue;
      const topY = Math.min(leftRect.y, rightRect.y) - 2;
      const bottomY = Math.max(leftRect.y + leftRect.height, rightRect.y + rightRect.height) + 2;
      const stackedVertically =
        Math.max(leftRect.y, rightRect.y) >=
        Math.min(leftRect.y + leftRect.height, rightRect.y + rightRect.height) - 2;
      const minX = Math.min(leftRect.x, rightRect.x) - BAR_GAP_SLOP_X_PX;
      const maxX = Math.max(leftRect.x + leftRect.width, rightRect.x + rightRect.width) + BAR_GAP_SLOP_X_PX;
      if (pointer.y >= topY && pointer.y <= bottomY && pointer.x >= minX && pointer.x <= maxX) {
        let targetZone;
        if (stackedVertically) {
          const leftOnTop = leftRect.y <= rightRect.y;
          const upper = leftOnTop ? leftRect : rightRect;
          const lower = leftOnTop ? rightRect : leftRect;
          const splitY = (upper.y + upper.height + lower.y) / 2;
          targetZone = pointer.y >= splitY ? (leftOnTop ? "right" : "left") : (leftOnTop ? "left" : "right");
        } else {
          const splitX = (leftRect.x + leftRect.width + rightRect.x) / 2;
          targetZone = pointer.x >= splitX ? "right" : "left";
        }
        const ids = normalized[bar][targetZone];
        const slotIndex = resolveHorizontalChipSlot(ids, bar, targetZone, pointer, chipBounds);
        return { kind: "zone", bar, targetZone, slotIndex };
      }
    }
  }

  // 3. Drop onto the middle terminal canvas removes a placed bar chip
  if (source === "bar" && pointInRect(pointer, removeBounds, 0, 0)) {
    return { kind: "remove" };
  }

  return null;
}

export function resolveCanopyDragDropTarget(opts = {}) {
  if (opts && opts.zones) {
    return resolveUnifiedCanopyDropTarget(opts);
  }
  const { bar, canopy, pointer, zoneBounds = null, rowBounds = null } = opts ?? {};
  if (!isValidBar(bar) || !pointer || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) {
    return null;
  }
  const leftRect = zoneBounds?.left ?? null;
  const rightRect = zoneBounds?.right ?? null;
  if (!leftRect && !rightRect) return null;

  const rects = [leftRect, rightRect].filter(Boolean);
  const minX = Math.min(...rects.map((r) => r.x)) - DROP_CANCEL_MARGIN_PX;
  const maxX = Math.max(...rects.map((r) => r.x + r.width)) + DROP_CANCEL_MARGIN_PX;
  const minY = Math.min(...rects.map((r) => r.y)) - DROP_CANCEL_MARGIN_PX;
  const maxY = Math.max(...rects.map((r) => r.y + r.height)) + DROP_CANCEL_MARGIN_PX;

  if (pointer.x < minX || pointer.x > maxX || pointer.y < minY || pointer.y > maxY) {
    return null;
  }

  let targetZone = "left";
  if (leftRect && rightRect) {
    const leftRightEdge = leftRect.x + leftRect.width;
    const rightLeftEdge = rightRect.x;
    const splitX = (leftRightEdge + rightLeftEdge) / 2;
    targetZone = pointer.x >= splitX ? "right" : "left";
  } else {
    targetZone = rightRect ? "right" : "left";
  }

  const normalized = normalizeCanopySettings(canopy);
  const enabledIds = normalized[bar][targetZone];
  const targetRect = targetZone === "left" ? leftRect : rightRect;

  if (enabledIds.length === 0) {
    return { bar, targetZone, slotIndex: 0 };
  }

  let slotIndex = enabledIds.length;
  for (let i = 0; i < enabledIds.length; i += 1) {
    const id = enabledIds[i];
    const rowKey = `${bar}:${targetZone}:${id}`;
    const rect = rowBounds?.[rowKey] ?? null;
    const midY = rect
      ? rect.y + rect.height / 2
      : (targetRect?.y ?? 0) + ESTIMATED_ZONE_HEADER_PX + i * ESTIMATED_ROW_HEIGHT_PX + ESTIMATED_ROW_HEIGHT_PX / 2;
    if (pointer.y < midY) {
      slotIndex = i;
      break;
    }
  }

  return { bar, targetZone, slotIndex };
}
