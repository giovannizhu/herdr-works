// Pure GPUI-free owner of per-host card presentation projection (discriminated
// presentation slots from already-parsed Host Daemon domain state), Resume Entry
// live countdown formatting, embedded toolbar summary, and shell framing.

import { formatCountdown, formatTargetTime } from "./countdown.js";
import { createTranslator } from "./i18n.js";
import { isConfiguredHostState } from "./protocol.js";

// Every projection takes an optional translator (`createTranslator(locale)`);
// English is the default so GPUI-free callers and tests need not pass one.
const EN = createTranslator("en");

export const HOST_STATES = Object.freeze([
  "loading",
  "offline",
  "not_installed",
  "setup_incomplete",
  "incompatible",
  "disabled",
  "ready_empty",
  "ready_queued",
]);

// Prunes manual-command expansion entries for hosts that left the active machine
// list or finished setup and entered a configured state.
export function pruneManualExpanded(expanded, hosts) {
  if (!(expanded instanceof Set) || expanded.size === 0) return;
  const keep = new Set();
  for (const host of Array.isArray(hosts) ? hosts : []) {
    if (host?.key && !isConfiguredHostState(host.state)) {
      keep.add(host.key);
    }
  }
  for (const key of expanded) {
    if (!keep.has(key)) {
      expanded.delete(key);
    }
  }
}

export function projectPanelShell(props = {}) {
  const embedded = Boolean(props?.embedded === true);
  const hasOverlay = Boolean(props?.overlay);
  return {
    embedded,
    showHeader: !embedded,
    showClose: !embedded && hasOverlay,
    showOuterChrome: !embedded,
    canEscapeClose: !embedded && hasOverlay,
  };
}

function folderBasename(rawPath) {
  const clean = String(rawPath ?? "").trim().replace(/[\\/]+$/, "");
  if (!clean) return "";
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : clean;
}

// Formats display title, deduplicated folder subtitle, retry badge, live
// countdown, and target wall-clock time from a domain Resume Entry.
export function projectResumeEntry(entry, { nowMs, retryCap = 3, utc = false, tr = EN } = {}) {
  const terminalId = String(entry?.terminalId ?? "").trim();
  const rawTitle = String(entry?.title ?? "").trim();
  const baseFolder = folderBasename(
    String(entry?.where ?? "").trim() || String(entry?.cwd ?? "").trim(),
  );
  const title = rawTitle || baseFolder || terminalId || tr("entry.untitled");
  const folder = rawTitle && baseFolder && baseFolder !== rawTitle ? baseFolder : "";
  const attempt =
    typeof entry?.attempt === "number" && Number.isFinite(entry.attempt)
      ? Math.max(0, Math.floor(entry.attempt))
      : 0;
  const cap =
    typeof retryCap === "number" && Number.isFinite(retryCap) && retryCap > 0
      ? Math.floor(retryCap)
      : 0;
  const retryLabel =
    attempt > 0
      ? cap > 0
        ? tr("entry.retryOfCap", { attempt, cap })
        : tr("entry.retry", { attempt })
      : "";

  return {
    terminalId,
    title,
    folder,
    model: String(entry?.model ?? "").trim(),
    countdown: formatCountdown(entry?.resumeAt, nowMs, tr),
    targetTime: formatTargetTime(entry?.resumeAt, nowMs, { utc, tr }),
    timingSource: String(entry?.timingSource ?? ""),
    attempt,
    retryLabel,
    turn: typeof entry?.turn === "number" ? entry.turn : null,
  };
}

export function summarizeHosts(hosts, tr = EN) {
  const list = Array.isArray(hosts) ? hosts : [];
  if (list.length === 0) return "";
  let ready = 0;
  let paused = 0;
  let setupNeeded = 0;
  let notInstalled = 0;
  let updateNeeded = 0;
  let offline = 0;
  let loading = 0;

  for (const host of list) {
    switch (host?.state) {
      case "ready_empty":
      case "ready_queued":
        ready += 1;
        break;
      case "disabled":
        paused += 1;
        break;
      case "setup_incomplete":
        setupNeeded += 1;
        break;
      case "not_installed":
        notInstalled += 1;
        break;
      case "incompatible":
        updateNeeded += 1;
        break;
      case "offline":
        offline += 1;
        break;
      default:
        loading += 1;
        break;
    }
  }

  const parts = [];
  if (ready > 0) parts.push(tr.count("summary.ready", ready));
  if (paused > 0) parts.push(tr.count("summary.paused", paused));
  if (setupNeeded > 0) parts.push(tr.count("summary.setupNeeded", setupNeeded));
  if (updateNeeded > 0) parts.push(tr.count("summary.updateNeeded", updateNeeded));
  if (notInstalled > 0) parts.push(tr.count("summary.notInstalled", notInstalled));
  if (offline > 0) parts.push(tr.count("summary.offline", offline));
  if (parts.length === 0 && loading > 0) return tr("panel.checking");
  return parts.join(" · ");
}

function buildSubline(tr, busy, { versionLabel = "", queueCountLabel = "", hint = "" } = {}) {
  if (busy?.action) {
    return { kind: "busy", text: tr.msg(busy.detail) || tr("panel.working") };
  }
  if (!versionLabel && !queueCountLabel && !hint) return null;
  return { kind: "meta", versionLabel, queueCountLabel, hint };
}

function buildButtonDescriptor({ action, idPrefix, label, busyLabel, variant, isBusy, canAct }) {
  return {
    kind: "button",
    action,
    idPrefix,
    label: isBusy ? busyLabel : label,
    variant,
    busy: isBusy,
    disabled: !canAct,
  };
}

function buildSetupDetail(tr, snapshot) {
  const hookInstalled = Boolean(snapshot?.hookInstalled);
  const daemonRunning = Boolean(snapshot?.daemonRunning);
  if (!hookInstalled && !daemonRunning) return tr("card.setup.both");
  if (!hookInstalled) return tr("card.setup.hookMissing");
  return tr("card.setup.serviceStopped");
}

function buildOfflineBadgeAndDetail(tr, hostDomain) {
  switch (hostDomain.offlineReason) {
    case "timeout":
      return {
        badge: { label: tr("badge.timedOut"), tone: "muted", icon: null },
        detail: tr("offline.timeout"),
        retryable: true,
      };
    case "unreachable":
      return {
        badge: { label: tr("badge.offline"), tone: "muted", icon: null },
        detail: tr("offline.unreachable"),
        retryable: false,
      };
    case "error":
      return {
        badge: { label: tr("badge.error"), tone: "error", icon: null },
        detail: tr.msg(hostDomain.offlineError) || tr("offline.queryFailed"),
        retryable: true,
      };
    default:
      return {
        badge: { label: tr("badge.offline"), tone: "muted", icon: null },
        detail: tr("offline.generic"),
        retryable: false,
      };
  }
}

// Projects a parsed HostDomainState into explicit discriminated presentation
// slots so host-card.js remains a flat, pure GPUI renderer with zero domain
// state re-switching.
export function projectHostCard(hostDomain, { nowMs = Date.now(), utc = false, tr = EN } = {}) {
  const target = hostDomain.target;
  const busy = hostDomain.busy;
  const busyAction = busy?.action || null;
  const caps = hostDomain.capabilities;
  const actionError = tr.msg(hostDomain.actionError);
  const overrideManual = hostDomain.manualCommand || "";
  const snapshot = hostDomain.snapshot;
  const compat = snapshot?.compat ?? null;

  const identity = {
    key: hostDomain.key,
    machine: hostDomain.machine,
    label: hostDomain.isLocal ? tr("host.local") : hostDomain.label,
    isLocal: hostDomain.isLocal,
    state: hostDomain.state,
  };

  if (hostDomain.state === "loading") {
    return {
      ...identity,
      badge: {
        label: tr(hostDomain.loadingReason === "connecting" ? "panel.connecting" : "panel.checking"),
        tone: "neutral",
        icon: "spinner",
      },
      subline: buildSubline(tr, busy),
      headerAction: null,
      restartStrip: null,
      body: { kind: "none" },
      notices: [],
      recovery: null,
    };
  }

  if (hostDomain.state === "offline") {
    const { badge, detail, retryable } = buildOfflineBadgeAndDetail(tr, hostDomain);
    return {
      ...identity,
      badge,
      subline: buildSubline(tr, busy),
      headerAction: retryable
        ? buildButtonDescriptor({
            action: "retry",
            idPrefix: "retry",
            label: tr("action.retry"),
            busyLabel: tr("panel.checking"),
            variant: "secondary",
            isBusy: busyAction === "retry",
            canAct: caps.canRetry,
          })
        : null,
      restartStrip: null,
      body: { kind: "caption", text: detail },
      notices: [],
      recovery: null,
    };
  }

  if (hostDomain.state === "not_installed") {
    const command = overrideManual || target.installCommand;
    return {
      ...identity,
      badge: { label: tr("badge.notInstalled"), tone: "muted", icon: null },
      subline: buildSubline(tr, busy),
      headerAction: buildButtonDescriptor({
        action: "install",
        idPrefix: "install",
        label: tr("action.install"),
        busyLabel: tr("action.installing"),
        variant: "primary",
        isBusy: busyAction === "install",
        canAct: caps.canInstall,
      }),
      restartStrip: null,
      body: { kind: "none" },
      notices: [],
      recovery: {
        description: tr("card.installHint"),
        error: actionError,
        command,
        commandKind: "install",
        allowManualToggle: Boolean(command) && !actionError,
      },
    };
  }

  if (hostDomain.state === "incompatible") {
    const isHostOutdated = compat?.outdatedSide === "host";
    const command = overrideManual || compat?.upgradeCommand || "";
    return {
      ...identity,
      badge: { label: tr("badge.updateNeeded"), tone: "warning", icon: null },
      subline: buildSubline(tr, busy, { versionLabel: compat?.versionLabel || "" }),
      headerAction: isHostOutdated
        ? buildButtonDescriptor({
            action: "update",
            idPrefix: "update",
            label: tr("action.update"),
            busyLabel: tr("action.updating"),
            variant: "primary",
            isBusy: busyAction === "update",
            canAct: caps.canUpdate,
          })
        : null,
      restartStrip: null,
      body: { kind: "none" },
      notices: [],
      recovery: {
        description: tr.msg(compat?.reason),
        error: actionError,
        command,
        commandKind: "upgrade",
        allowManualToggle: Boolean(command) && !actionError,
      },
    };
  }

  if (hostDomain.state === "setup_incomplete") {
    const command = overrideManual || target.hookCommand(snapshot?.executable || "");
    return {
      ...identity,
      badge: { label: tr("badge.setupNeeded"), tone: "warning", icon: null },
      subline: buildSubline(tr, busy, { versionLabel: compat?.versionLabel || "" }),
      headerAction: buildButtonDescriptor({
        action: "setup",
        idPrefix: "setup",
        label: tr("action.completeSetup"),
        busyLabel: tr("action.settingUp"),
        variant: "primary",
        isBusy: busyAction === "setup",
        canAct: caps.canCompleteSetup,
      }),
      restartStrip: null,
      body: { kind: "none" },
      notices: [],
      recovery: {
        description: buildSetupDetail(tr, snapshot),
        error: actionError,
        command,
        commandKind: "hook",
        allowManualToggle: false,
      },
    };
  }

  // Configured host states: disabled | ready_empty | ready_queued
  const enabled = Boolean(snapshot?.enabled);
  const entries =
    hostDomain.state === "ready_queued"
      ? snapshot.queue.map((entry) =>
          projectResumeEntry(entry, { nowMs, retryCap: snapshot.retryCap, utc, tr }),
        )
      : [];
  const queueCountLabel = entries.length > 0 ? tr.count("card.waiting", entries.length) : "";
  const modHint = compat?.outdatedSide === "mod" ? tr.msg(compat.updateHint) : "";

  const updateButton =
    compat?.outdatedSide === "host"
      ? buildButtonDescriptor({
          action: "update",
          idPrefix: "update",
          label: tr("action.update"),
          busyLabel: tr("action.updating"),
          variant: "secondary",
          isBusy: busyAction === "update",
          canAct: caps.canUpdate,
        })
      : null;

  const restartStrip =
    compat?.restartRequired && compat?.compatible
      ? {
          note: compat.versionLabel
            ? tr("card.restart.withVersion", { version: compat.versionLabel })
            : tr("card.restart.generic"),
          button: buildButtonDescriptor({
            action: "restart",
            idPrefix: "restart",
            label: tr("action.restart"),
            busyLabel: tr("action.restarting"),
            variant: "secondary",
            isBusy: busyAction === "restart",
            canAct: caps.canRestartDaemon,
          }),
        }
      : null;

  const recovery = actionError
    ? {
        description: "",
        error: actionError,
        command: overrideManual || compat?.upgradeCommand || "",
        commandKind: "upgrade",
        allowManualToggle: false,
      }
    : null;

  let badge;
  let body;
  if (hostDomain.state === "disabled") {
    badge = { label: tr("badge.paused"), tone: "muted", icon: null };
    body = { kind: "caption", text: tr("card.paused") };
  } else if (entries.length > 0) {
    badge = { label: tr("badge.ready"), tone: "ready", icon: "check" };
    body = { kind: "queue", canCancel: caps.canCancel, entries };
  } else {
    badge = { label: tr("badge.ready"), tone: "ready", icon: "check" };
    body = { kind: "caption", text: tr("card.watching") };
  }

  return {
    ...identity,
    badge,
    subline: buildSubline(tr, busy, {
      versionLabel: compat?.versionLabel || "",
      queueCountLabel,
      hint: modHint,
    }),
    headerAction: {
      kind: "configured",
      toggle: { enabled, interactive: caps.canToggle },
      updateButton,
    },
    restartStrip,
    body,
    notices: snapshot?.notices ?? [],
    recovery,
  };
}
