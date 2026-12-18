// GPUI-free owner for the Arbor Settings quick-entry tab (ADR 0017 `arborSettings` seam).
// Handles embedded mode detection, launch-prop validation, host resolution, overlay handoff,
// and state projection for the 580x547 companion tab without any gpui/herdr imports.

import { TARGET_DEFINITIONS } from "./capabilities.js";
import { contractHomePath } from "./host-scripts.js";
import { createTranslator } from "./i18n.js";
import { adoptionStateTone, machineStateTone } from "./ui-text.js";
import {
  isLocalMachine,
  normalizeMachineId,
  resolveDefaultMachine,
} from "./machines.js";

export const ARBOR_SETTINGS_OVERLAY_MODE = "arbor-settings-tab";

export const FULL_EDITOR_OVERLAY_SPEC = Object.freeze({
  mod: "status-bar-editor",
  kind: "dialog",
  width: 0.88,
  height: 0.86,
});

export const VALID_LAUNCH_TABS = Object.freeze([
  "shared",
  "claude",
  "antigravity",
  "codex",
  "pi",
]);

export const VALID_LAUNCH_ACTIONS = Object.freeze(["apply", "snapshots"]);

const VALID_TAB_SET = new Set(VALID_LAUNCH_TABS);
const VALID_ACTION_SET = new Set(VALID_LAUNCH_ACTIONS);

function hasEmbeddedMarker(props) {
  if (!props || typeof props !== "object") return false;
  return props.embedded === true || props.overlayMode === ARBOR_SETTINGS_OVERLAY_MODE;
}

export function isEmbeddedSettingsMode(initProps = null, liveProps = null) {
  return hasEmbeddedMarker(initProps) || hasEmbeddedMarker(liveProps);
}

function normalizeLaunchTab(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return VALID_TAB_SET.has(trimmed) ? trimmed : null;
}

function normalizeLaunchAction(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return VALID_ACTION_SET.has(trimmed) ? trimmed : null;
}

export function normalizeLaunchProps(rawProps) {
  const raw = rawProps && typeof rawProps === "object" ? rawProps : null;
  const hasInitialMachine = Boolean(
    raw &&
      Object.prototype.hasOwnProperty.call(raw, "initialMachine") &&
      raw.initialMachine !== undefined
  );
  const initialMachine = hasInitialMachine ? normalizeMachineId(raw.initialMachine) : null;
  const initialTab = raw ? normalizeLaunchTab(raw.initialTab) : null;
  const initialAction = raw ? normalizeLaunchAction(raw.initialAction) : null;
  return {
    hasInitialMachine,
    initialMachine,
    initialTab,
    initialAction,
  };
}

export function resolveLaunchMachine(launchProps, spaces = [], discoveredMachines = []) {
  if (launchProps?.hasInitialMachine) {
    if (launchProps.initialMachine === null) {
      return null;
    }
    const list = Array.isArray(discoveredMachines) ? discoveredMachines : [];
    const found = list.some(
      (m) => m && !m.isLocal && normalizeMachineId(m.id) === launchProps.initialMachine
    );
    if (found) {
      return launchProps.initialMachine;
    }
  }
  return resolveDefaultMachine(spaces, discoveredMachines);
}

export function buildFullEditorLaunch({
  mode = "dialog",
  tab = null,
  machine = undefined,
  action = null,
} = {}) {
  const propsObj = {};
  const validTab = normalizeLaunchTab(tab);
  if (validTab) {
    propsObj.initialTab = validTab;
  }
  if (machine !== undefined) {
    propsObj.initialMachine = normalizeMachineId(machine);
  }
  const validAction = normalizeLaunchAction(action);
  if (validAction) {
    propsObj.initialAction = validAction;
  }
  const props = Object.keys(propsObj).length > 0 ? propsObj : null;

  if (mode === "tab") {
    return {
      kind: "command",
      command: "tab.new",
      args: {
        mod: "status-bar-editor",
        ...(props ? { props } : {}),
      },
    };
  }

  return {
    kind: "overlay",
    spec: {
      ...FULL_EDITOR_OVERLAY_SPEC,
      ...(props ? { props } : {}),
    },
    fallbackCommand: {
      command: "mod.open",
      args: { name: "status-bar-editor" },
    },
  };
}

export function launchFullEditor(
  host,
  {
    mode = "dialog",
    tab = null,
    machine = undefined,
    action = null,
    replaceOverlayId = null,
  } = {}
) {
  const launch = buildFullEditorLaunch({ mode, tab, machine, action });
  const canClose = Boolean(replaceOverlayId && typeof host?.closeOverlay === "function");

  if (launch.kind === "command") {
    if (typeof host?.run !== "function") {
      return { launched: false, launch };
    }
    if (canClose) host.closeOverlay(replaceOverlayId);
    const result = host.run(launch.command, launch.args);
    return { launched: true, via: "run", launch, result };
  }

  const canOpenOverlay = typeof host?.openOverlay === "function";
  const canFallbackRun = typeof host?.run === "function";
  if (!canOpenOverlay && !canFallbackRun) {
    return { launched: false, launch };
  }

  if (canClose) host.closeOverlay(replaceOverlayId);
  if (canOpenOverlay) {
    const result = host.openOverlay(launch.spec);
    return { launched: true, via: "openOverlay", launch, result };
  }
  const result = host.run(launch.fallbackCommand.command, launch.fallbackCommand.args);
  return { launched: true, via: "fallback", launch, result };
}

function toBadgeTone(state) {
  const tone = adoptionStateTone(state);
  return tone === "neutral" ? "muted" : tone;
}

const EN_TR = createTranslator("en");
const BADGE_STATES = new Set(["checking", "managed", "external", "conflict", "error"]);

function formatAdoptionBadgeLabel(state, tr) {
  return tr(`settingsEntry.badge.${BADGE_STATES.has(state) ? state : "default"}`);
}

function formatTargetDetail(desc, inspection, state, homeDir, tr) {
  if (state === "error" && inspection?.error) {
    return tr.msg(inspection.error);
  }
  if (
    state === "conflict" &&
    Array.isArray(inspection?.competingExtensions) &&
    inspection.competingExtensions.length > 0
  ) {
    return tr("settingsEntry.competingFooter", { extensions: inspection.competingExtensions.join(", ") });
  }
  if (typeof inspection?.note === "string" && inspection.note.trim()) {
    return inspection.note.trim();
  }
  if (typeof inspection?.displayPath === "string" && inspection.displayPath.trim()) {
    return inspection.displayPath.trim();
  }
  const rawPath = inspection?.configPath || inspection?.targetPath || "";
  if (rawPath) {
    return homeDir ? contractHomePath(rawPath, homeDir) : String(rawPath);
  }
  return desc?.configRelPath ? `~/${desc.configRelPath}` : "";
}

function formatSummary({ isChecking, host, targets }, tr) {
  if (isChecking) return tr("settingsEntry.summary.checking");
  if (!host.ready) {
    if (host.status === "needs_login") return tr("settingsEntry.summary.needsLogin");
    if (host.status === "loading") return tr("settingsEntry.summary.connecting");
    return tr("settingsEntry.summary.unreachable");
  }

  const counts = { error: 0, conflict: 0, external: 0, managed: 0, default: 0 };
  for (const target of targets) {
    if (Object.prototype.hasOwnProperty.call(counts, target.state)) {
      counts[target.state] += 1;
    } else {
      counts.default += 1;
    }
  }

  const parts = [];
  for (const state of ["error", "conflict", "external", "managed", "default"]) {
    if (counts[state] > 0) parts.push(tr.count(`settingsEntry.summary.${state}`, counts[state]));
  }
  return parts.length > 0 ? parts.join(" · ") : tr("settingsEntry.summary.none");
}

export function projectSettingsEntryState({
  hydrated = false,
  hydrating = false,
  machines = [],
  activeMachine = null,
  machineStatus = "ready",
  machineError = null,
  descriptors = TARGET_DEFINITIONS,
  inspections = {},
  snapshots = [],
  dirty = false,
  homeDir = "",
  tr = EN_TR,
} = {}) {
  const localLabel = tr("machine.local");
  const normalizedActive = normalizeMachineId(activeMachine);
  const rawMachines = Array.isArray(machines) && machines.length > 0
    ? machines
    : [{ id: null, label: localLabel, isLocal: true, state: "connected" }];

  const hosts = rawMachines.map((m) => {
    const isLocal = Boolean(m?.isLocal || isLocalMachine(m?.id));
    const id = isLocal ? null : normalizeMachineId(m?.id);
    const label = isLocal ? localLabel : String(m?.label || id || "remote");
    const state = isLocal ? "connected" : String(m?.state || "unreachable");
    const selected = isLocal ? normalizedActive === null : id === normalizedActive;
    return { id, label, isLocal, state, selected };
  });

  const activeDesc =
    rawMachines.find((m) => normalizeMachineId(m?.id) === normalizedActive) || null;
  const isLocalHost = isLocalMachine(normalizedActive);
  const resolvedStatus = isLocalHost
    ? "ready"
    : String(
        machineStatus ||
          (activeDesc?.state === "connected" ? "ready" : activeDesc?.state || "unreachable")
      );
  const hostReady = isLocalHost
    ? true
    : resolvedStatus === "ready" || resolvedStatus === "connected";

  const host = {
    id: normalizedActive,
    label: isLocalHost
      ? localLabel
      : String(activeDesc?.label || normalizedActive || localLabel),
    isLocal: isLocalHost,
    status: resolvedStatus,
    ready: hostReady,
    error: isLocalHost ? null : (tr.msg(machineError || activeDesc?.why) || null),
    tone: machineStateTone(resolvedStatus, isLocalHost),
  };

  const isChecking = !hydrated || Boolean(hydrating);
  const descriptorList =
    Array.isArray(descriptors) && descriptors.length > 0 ? descriptors : TARGET_DEFINITIONS;
  const inspectionsMap = inspections && typeof inspections === "object" ? inspections : {};

  const targets = descriptorList.map((desc) => {
    const inspection = inspectionsMap[desc.id] || null;
    const state = isChecking ? "checking" : String(inspection?.adoptionState || "default");
    return {
      id: desc.id,
      label: String(desc.fullName || desc.label || desc.id),
      state,
      badgeLabel: formatAdoptionBadgeLabel(state, tr),
      badgeTone: state === "checking" ? "muted" : toBadgeTone(state),
      detail: formatTargetDetail(desc, inspection, state, homeDir, tr),
      clickable: Boolean(host.ready),
    };
  });

  const snapshotCount = Array.isArray(snapshots) ? snapshots.length : 0;
  const snapshotLabel =
    snapshotCount === 0 ? tr("settingsEntry.snapshots.none") : tr.count("settingsEntry.snapshots.saved", snapshotCount);

  return {
    host,
    hosts,
    summary: formatSummary({ isChecking, host, targets }, tr),
    targets,
    snapshots: {
      count: snapshotCount,
      label: snapshotLabel,
    },
    canApply: Boolean(hydrated && !hydrating && host.ready),
    dirty: Boolean(dirty),
  };
}
