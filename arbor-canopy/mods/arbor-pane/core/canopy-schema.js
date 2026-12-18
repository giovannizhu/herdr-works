// Pure GPUI-free Canopy configuration schema and normalization.
// Mirrored identically across arbor-sidebar, arbor-pane, and arbor-status.

export const CANOPY_SHARED_KEY = "herdr-works.arbor.canopy";

export const CANOPY_ALL_CHIP_IDS = Object.freeze([
  "pane.identity",
  "pane.branch",
  "pane.folder",
  "pane.model",
  "pane.context",
  "pane.turn_time",
  "pane.cost",
  "pane.quota",
  "pane.proc",
  "pane.status",
  "global.host",
  "global.cpu_ram",
  "global.disk",
  "global.net",
  "global.git_sync",
  "global.agents",
  "global.quota",
  "global.palette",
]);

// Compatibility exports: all 18 detectors are eligible on Pane Header, Bottom Status Bar, or both.
export const CANOPY_PANE_CHIP_IDS = CANOPY_ALL_CHIP_IDS;
export const CANOPY_STATUS_CHIP_IDS = CANOPY_ALL_CHIP_IDS;

const ALL_CHIP_SET = new Set(CANOPY_ALL_CHIP_IDS);

// The one owner of "which Telemetry Hub collector feeds which detector". The Telemetry Hub decides
// whether a collector runs from this table (via `isAnyChipPlaced` + `chipIdsFedBy`), never from their own chip lists,
// so a detector that can move between bars keeps its data wherever it is placed. Every detector in
// CANOPY_ALL_CHIP_IDS must appear here (tests enforce it); `[]` means it reads Herdr state directly.
export const DETECTOR_COLLECTORS = Object.freeze({
  "pane.identity": Object.freeze([]),
  "pane.branch": Object.freeze(["git"]),
  "pane.folder": Object.freeze([]),
  "pane.model": Object.freeze(["session"]),
  "pane.context": Object.freeze(["session"]),
  "pane.turn_time": Object.freeze(["session", "session-clock"]),
  "pane.cost": Object.freeze(["session"]),
  "pane.quota": Object.freeze(["account-usage"]),
  "pane.proc": Object.freeze(["session-proc"]),
  "pane.status": Object.freeze([]),
  "global.host": Object.freeze(["machine"]),
  "global.cpu_ram": Object.freeze(["machine"]),
  "global.disk": Object.freeze(["machine"]),
  "global.net": Object.freeze(["machine"]),
  "global.git_sync": Object.freeze(["git"]),
  "global.agents": Object.freeze([]),
  "global.quota": Object.freeze(["account-usage"]),
  "global.palette": Object.freeze([]),
});

/** Detector ids whose data comes from `collector` (a Telemetry Hub collector name). */
export function chipIdsFedBy(collector) {
  return CANOPY_ALL_CHIP_IDS.filter((id) => DETECTOR_COLLECTORS[id]?.includes(collector));
}

/**
 * Where `chipId` is currently shown: any of "paneHeader" / "statusBar". A bar that is hidden
 * (`paneHeader.reveal === "hidden"`, `statusBar.visible === false`) shows nothing.
 */
export function chipPlacements(canopy, chipId) {
  const cfg = normalizeCanopySettings(canopy);
  const out = [];
  const has = (zone) => zone.left.includes(chipId) || zone.right.includes(chipId);
  if (cfg.paneHeader.reveal !== "hidden" && has(cfg.paneHeader)) out.push("paneHeader");
  if (cfg.statusBar.visible && has(cfg.statusBar)) out.push("statusBar");
  return out;
}

/** True when any of `chipIds` is shown on a visible bar; pass `surface` to ask about one bar. */
export function isAnyChipPlaced(canopy, chipIds, surface = null) {
  return chipIds.some((id) => {
    const at = chipPlacements(canopy, id);
    return surface ? at.includes(surface) : at.length > 0;
  });
}

export const LEGACY_CHIP_EXPANSIONS = Object.freeze({
  "global.disk_net": Object.freeze(["global.disk", "global.net"]),
});

export const CANOPY_PRESETS = Object.freeze({
  quiet: Object.freeze({
    paneHeader: Object.freeze({
      reveal: "always",
      left: Object.freeze(["pane.identity"]),
      right: Object.freeze(["pane.status"]),
    }),
    statusBar: Object.freeze({
      visible: true,
      left: Object.freeze(["global.host"]),
      right: Object.freeze(["global.agents"]),
    }),
  }),
  balanced: Object.freeze({
    paneHeader: Object.freeze({
      reveal: "always",
      left: Object.freeze(["pane.identity", "pane.branch"]),
      right: Object.freeze(["pane.model", "pane.context", "pane.status"]),
    }),
    statusBar: Object.freeze({
      visible: true,
      left: Object.freeze(["global.host", "global.cpu_ram", "global.git_sync"]),
      right: Object.freeze(["global.agents", "global.palette"]),
    }),
  }),
  singleBar: Object.freeze({
    paneHeader: Object.freeze({
      reveal: "hidden",
      left: Object.freeze(["pane.identity"]),
      right: Object.freeze(["pane.status"]),
    }),
    statusBar: Object.freeze({
      visible: true,
      left: Object.freeze(["global.host", "pane.identity", "global.git_sync"]),
      right: Object.freeze(["pane.model", "pane.context", "global.agents", "global.palette"]),
    }),
  }),
});

export const DEFAULT_CANOPY_SETTINGS = Object.freeze({
  paneHeader: Object.freeze({
    position: "top",
    ...CANOPY_PRESETS.balanced.paneHeader,
  }),
  statusBar: CANOPY_PRESETS.balanced.statusBar,
  system: Object.freeze({
    dockBadge: true,
    windowTitle: true,
  }),
});

function normalizeZonePair(rawLeft, rawRight, defaultLeft, defaultRight, allowedSet) {
  const seen = new Set();
  const filterList = (list) => {
    const out = [];
    for (const item of list) {
      if (typeof item !== "string") continue;
      const rawId = item.trim();
      const expanded = LEGACY_CHIP_EXPANSIONS[rawId] ?? [rawId];
      for (const id of expanded) {
        if (!allowedSet.has(id) || seen.has(id)) continue;
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  };

  const leftSource = Array.isArray(rawLeft) ? rawLeft : defaultLeft;
  const rightSource = Array.isArray(rawRight) ? rawRight : defaultRight;
  const left = filterList(leftSource);
  const right = filterList(rightSource);
  return { left, right };
}

export function normalizeCanopySettings(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const rawPane =
    src.paneHeader && typeof src.paneHeader === "object" && !Array.isArray(src.paneHeader)
      ? src.paneHeader
      : {};
  const rawStatus =
    src.statusBar && typeof src.statusBar === "object" && !Array.isArray(src.statusBar)
      ? src.statusBar
      : {};
  const rawSystem =
    src.system && typeof src.system === "object" && !Array.isArray(src.system)
      ? src.system
      : {};

  const position =
    rawPane.position === "top" || rawPane.position === "bottom"
      ? rawPane.position
      : DEFAULT_CANOPY_SETTINGS.paneHeader.position;
  const reveal =
    rawPane.reveal === "always" || rawPane.reveal === "hover" || rawPane.reveal === "hidden"
      ? rawPane.reveal
      : DEFAULT_CANOPY_SETTINGS.paneHeader.reveal;

  const paneZones = normalizeZonePair(
    rawPane.left,
    rawPane.right,
    DEFAULT_CANOPY_SETTINGS.paneHeader.left,
    DEFAULT_CANOPY_SETTINGS.paneHeader.right,
    ALL_CHIP_SET,
  );
  const statusZones = normalizeZonePair(
    rawStatus.left,
    rawStatus.right,
    DEFAULT_CANOPY_SETTINGS.statusBar.left,
    DEFAULT_CANOPY_SETTINGS.statusBar.right,
    ALL_CHIP_SET,
  );

  return {
    paneHeader: {
      position,
      reveal,
      left: paneZones.left,
      right: paneZones.right,
    },
    statusBar: {
      visible:
        typeof rawStatus.visible === "boolean"
          ? rawStatus.visible
          : DEFAULT_CANOPY_SETTINGS.statusBar.visible,
      left: statusZones.left,
      right: statusZones.right,
    },
    system: {
      dockBadge:
        typeof rawSystem.dockBadge === "boolean"
          ? rawSystem.dockBadge
          : DEFAULT_CANOPY_SETTINGS.system.dockBadge,
      windowTitle:
        typeof rawSystem.windowTitle === "boolean"
          ? rawSystem.windowTitle
          : DEFAULT_CANOPY_SETTINGS.system.windowTitle,
    },
  };
}

export function mergeCanopySettings(base, patch) {
  const cur = normalizeCanopySettings(base);
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return cur;
  }
  const merged = {
    paneHeader: {
      ...cur.paneHeader,
      ...(patch.paneHeader && typeof patch.paneHeader === "object" && !Array.isArray(patch.paneHeader)
        ? patch.paneHeader
        : {}),
    },
    statusBar: {
      ...cur.statusBar,
      ...(patch.statusBar && typeof patch.statusBar === "object" && !Array.isArray(patch.statusBar)
        ? patch.statusBar
        : {}),
    },
    system: {
      ...cur.system,
      ...(patch.system && typeof patch.system === "object" && !Array.isArray(patch.system)
        ? patch.system
        : {}),
    },
  };
  return normalizeCanopySettings(merged);
}
