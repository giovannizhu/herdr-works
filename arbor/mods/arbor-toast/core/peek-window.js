// Pure GPUI-free Arbor Peek Window geometry, `openOverlay` layout builder (draggable header +
// quick-reply body, ADR 0010), live Peek Header & Body view-model projectors, close-before-
// focus / collapse-to-toast / `hc` dispatchers, and preview target resolver.
// Zero GPUI / Herdr runtime imports.

import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  createTranslator,
  t,
} from "./i18n.js";
import { formatElapsedDuration, resolveSessionTarget } from "./toast-model.js";
import {
  PEEK_FEED_STATUS_KEY,
  compareUrgency,
  normalizeStatus,
  peekCorrectionFor,
  recognizeStatus,
  resolveAgentStatus,
  statusToken,
} from "./agent-status.js";
import { cleanLiveTitle } from "./session-projection.js";
import { isTerminalEnded, machineLayoutReady, terminalMachine } from "./live-terminal.js";
import {
  computeTailTransitionKey,
  extractOscInfo,
  formatBlockedKind,
  stripLeadingKindPrefix,
} from "./toast-snippets.js";
import { cleanScreenText } from "./transcript.js";
import {
  PEEK_WINDOW_CASCADE_MOD as SPEC_PEEK_WINDOW_CASCADE_MOD,
  PEEK_WINDOW_CASCADE_STEP as SPEC_PEEK_WINDOW_CASCADE_STEP,
  PEEK_WINDOW_MARGIN_BOTTOM as SPEC_PEEK_WINDOW_MARGIN_BOTTOM,
  PEEK_WINDOW_MAX_HEIGHT_RATIO as SPEC_PEEK_WINDOW_MAX_HEIGHT_RATIO,
  PEEK_WINDOW_MIN_MARGIN as SPEC_PEEK_WINDOW_MIN_MARGIN,
  buildPeekOverlaySpec as buildSpecPeekOverlaySpec,
  computeAdaptivePeekHeight,
  computePeekWindowGeometry as computeSpecPeekWindowGeometry,
  OPEN_PIPS_SHARED_KEY as SPEC_OPEN_PIPS_SHARED_KEY,
  PEEK_BODY_ROLE as SPEC_PEEK_BODY_ROLE,
  PEEK_HEADER_HEIGHT as SPEC_PEEK_HEADER_HEIGHT,
  PEEK_HEADER_ROLE as SPEC_PEEK_HEADER_ROLE,
  PEEK_WINDOW_BORDER_WIDTH as SPEC_PEEK_WINDOW_BORDER_WIDTH,
  PEEK_WINDOW_GAP as SPEC_PEEK_WINDOW_GAP,
  PEEK_WINDOW_PADDING_X as SPEC_PEEK_WINDOW_PADDING_X,
  PEEK_WINDOW_PADDING_Y as SPEC_PEEK_WINDOW_PADDING_Y,
  registerOpenPip as registerSpecOpenPip,
  unregisterOpenPip as unregisterSpecOpenPip,
} from "./peek-spec.js";

export {
  PEEK_OVERLAY_KEY,
  PEEK_OVERLAY_KEY_PREFIX,
  OPEN_PIPS_SHARED_KEY,
  PEEK_HEADER_ROLE,
  PEEK_HEADER_HEIGHT,
  PEEK_BODY_ROLE,
  PEEK_WINDOW_DEFAULT_WIDTH,
  PEEK_WINDOW_DEFAULT_HEIGHT,
  PEEK_WINDOW_BLOCKED_MIN_HEIGHT,
  PEEK_WINDOW_BLOCKED_DEFAULT_HEIGHT,
  PEEK_WINDOW_BLOCKED_MAX_HEIGHT,
  PEEK_WINDOW_MIN_WIDTH,
  PEEK_WINDOW_MAX_HEIGHT_RATIO,
  PEEK_WINDOW_MARGIN_RIGHT,
  PEEK_WINDOW_MARGIN_BOTTOM,
  PEEK_WINDOW_MIN_MARGIN,
  PEEK_WINDOW_CASCADE_STEP,
  PEEK_WINDOW_CASCADE_MOD,
  PEEK_WINDOW_MAX_MENU_CHOICES,
  buildPeekOverlayKey,
  registerOpenPip,
  unregisterOpenPip,
  computeAdaptivePeekHeight,
  computePeekWindowGeometry,
  buildPeekOverlaySpec,
} from "./peek-spec.js";

// Who owns each open-Peek registry entry: the header instance (its `pipToken`) of the window
// that shows that terminal now. Reopening a Peek under its key (to resize) replaces the
// window, and Herdr may close the old header after the new one has started; the old close must
// not drop an entry the new window still shows, or toasts leak past the open Peek.
export const PEEK_REGISTRY_OWNERS_KEY = "herdr-works.arbor.openPipOwners";

// The overlay id of the window that shows each terminal now, as its header sees it in
// `props().overlay`. A resize reopen gives the window a new id that the opener never sees, so
// `close-peek:<terminal>` closes by this id rather than the one `openOverlay` returned.
export const PEEK_REGISTRY_OVERLAYS_KEY = "herdr-works.arbor.openPipOverlays";

function normalizeOwners(owners) {
  return owners && typeof owners === "object" && !Array.isArray(owners) ? owners : {};
}

/**
 * Register `terminal` in the open-Peek registry, owned by `token` (a later claim wins), with
 * the claiming window's `overlay` id when it knows it. `registry` is
 * `{ openPips, owners, overlays }`; returns the next one.
 */
export function claimPeekRegistration(registry = {}, terminal, token = null, overlay = null) {
  const key = typeof terminal === "string" ? terminal.trim() : "";
  const { nextOpenPips } = registerSpecOpenPip(registry?.openPips, key);
  const owners = { ...normalizeOwners(registry?.owners) };
  const overlays = { ...normalizeOwners(registry?.overlays) };
  if (key && token) owners[key] = token;
  if (key && typeof overlay === "string" && overlay) overlays[key] = overlay;
  return { openPips: nextOpenPips, owners, overlays };
}

/** The live overlay id recorded for `terminal`'s Peek window, or null. */
export function peekRegistryOverlay(registry = {}, terminal) {
  const key = typeof terminal === "string" ? terminal.trim() : "";
  const id = key ? normalizeOwners(registry?.overlays)[key] : null;
  return typeof id === "string" && id ? id : null;
}

/**
 * A Peek window instance (`token`) goes away. Its entry leaves the registry unless a newer
 * window has claimed it since. A close with no token, or an entry nobody claimed, releases.
 */
export function releasePeekRegistration(registry = {}, terminal, token = null) {
  const key = typeof terminal === "string" ? terminal.trim() : "";
  const owners = { ...normalizeOwners(registry?.owners) };
  const overlays = { ...normalizeOwners(registry?.overlays) };
  const openPips = registerSpecOpenPip(registry?.openPips, "").nextOpenPips;
  const owner = key ? owners[key] : null;
  if (!key || (token && owner && owner !== token)) return { openPips, owners, overlays };
  delete owners[key];
  delete overlays[key];
  return { openPips: unregisterSpecOpenPip(openPips, key), owners, overlays };
}

/**
 * Read the registry from Herdr's shared store, apply `update`, and write back only what changed.
 * `host` is `{ shared, setShared }`.
 */
export function updatePeekRegistry(host, update) {
  const prev = {
    openPips: host.shared(SPEC_OPEN_PIPS_SHARED_KEY) ?? [],
    owners: host.shared(PEEK_REGISTRY_OWNERS_KEY) ?? {},
    overlays: host.shared(PEEK_REGISTRY_OVERLAYS_KEY) ?? {},
  };
  const next = update(prev);
  if (JSON.stringify(prev.owners) !== JSON.stringify(next.owners)) {
    host.setShared(PEEK_REGISTRY_OWNERS_KEY, next.owners);
  }
  if (next.overlays && JSON.stringify(prev.overlays) !== JSON.stringify(next.overlays)) {
    host.setShared(PEEK_REGISTRY_OVERLAYS_KEY, next.overlays);
  }
  if (JSON.stringify(prev.openPips) !== JSON.stringify(next.openPips)) {
    host.setShared(SPEC_OPEN_PIPS_SHARED_KEY, next.openPips);
  }
  return next;
}

// A Peek Window's layout has no `{ terminal }` block (its body reads the transcript, ADR 0010),
// so Herdr's "a layout window closes itself when its terminal ends" never applies: the window
// watches Herdr's live terminal list itself.
function readLiveList(host, name) {
  try {
    const list = typeof host?.[name] === "function" ? host[name]() : null;
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

/**
 * Close a Peek Window once its terminal ends. Call on every render of the window's header with
 * the previous result as `watch` (start with null). `peek` is `{ terminal, overlay, fallbackOverlay,
 * pipToken }`: `overlay` is this render's `props().overlay`, `fallbackOverlay` the id the header
 * remembers. `host` is the `herdr` module (`terminals`, `machines`, `shared`, `setShared`,
 * `closeOverlay`), `cx` the render's callback context: the close runs from `cx.timer.after(0)`,
 * outside the render. Returns the next watch.
 *
 * The terminal has ended when Herdr reports it finished/exited, or when it is missing from a
 * list that was read while its machine's layout is ready. A failed read, a loading layout, or
 * a machine that dropped off (its terminals may come back) is not an end.
 */
export function syncPeekTerminalEnd(watch, peek = {}, host = {}, cx = null) {
  const prev = watch ?? { closed: false };
  const terminal = typeof peek.terminal === "string" ? peek.terminal : "";
  if (prev.closed || !terminal) return prev;
  const terminals = readLiveList(host, "terminals");
  if (!terminals) return prev;
  const entry = terminals.find((t) => t?.address === terminal) ?? null;
  if (entry && !isTerminalEnded(entry)) return prev;
  if (!entry && !machineLayoutReady(readLiveList(host, "machines"), terminalMachine(terminal))) return prev;
  const overlayId =
    (typeof peek.overlay === "string" && peek.overlay) ||
    (typeof peek.fallbackOverlay === "string" && peek.fallbackOverlay) ||
    null;
  if (!overlayId) return prev;
  updatePeekRegistry(host, (reg) => releasePeekRegistration(reg, terminal, peek.pipToken ?? null));
  cx?.timer?.after?.(0, () => host.closeOverlay?.(overlayId));
  return { closed: true };
}

let peekRegistryTokenSeq = 0;

/** A token naming one Peek window instance in the registry. */
export function createPeekRegistryToken(now = Date.now()) {
  peekRegistryTokenSeq += 1;
  return `${Number(now).toString(36)}-${peekRegistryTokenSeq}`;
}

export const PEEK_ELAPSED_TICK_MS = 1000;
export const PEEK_KEY_CONTEXT = "ArborPeekBody";
export const PEEK_ACTIONS = Object.freeze({
  close: "arbor-peek::close",
});

/**
 * Keymap bindings installed via `cx.bind_keys(...)` while a Peek Window body has focus so
 * `cmd-w` (platform modifier across macOS/Linux/Windows in GPUI) closes the Peek overlay
 * instead of falling through to Herdr's global `tab.close` binding on the main window.
 */
export function peekKeyBindings() {
  return [{ keystroke: "cmd-w", action: PEEK_ACTIONS.close, context: PEEK_KEY_CONTEXT }];
}

const BLOCKED_ANSI_RE =
  // eslint-disable-next-line no-control-regex
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;
const BLOCKED_MENU_LINE_RE = /^\s*(?:[│┃|]\s*)?(?:[❯›>▸➜→]\s*)?(\d)[.)]\s+(.+?)\s*(?:[│┃|])?\s*$/;
const BARE_PROMPT_LINE_RE = /^[\s>$%❯›#]+$/;

// Peek header labels per Agent Status; the colour token comes from Agent Status.
const STATUS_LABEL_KEYS = Object.freeze({
  blocked: "peek.status.blocked",
  working: "peek.status.working",
  done: "peek.status.done",
  idle: "peek.status.idle",
  ended: "peek.status.ended",
});

function isLocalizedFallbackValue(value, key) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return true;
  return SUPPORTED_LOCALES.some((loc) => trimmed === t(loc.code, key));
}

function normalizeRemoteMachine(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "local") return null;
  return trimmed;
}

function positiveTimestamp(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function resolveCommonPeekState(rawProps = {}, snapshot = {}, locale = undefined) {
  const p = rawProps ?? {};
  const tr = createTranslator(locale ?? snapshot?.locale);
  const now = Number.isFinite(snapshot?.now) ? snapshot.now : Date.now();
  const terminal = typeof p.terminal === "string" && p.terminal.trim() ? p.terminal.trim() : null;
  const payloadTitle =
    typeof p.sessionTitle === "string" && p.sessionTitle.trim()
      ? cleanLiveTitle(p.sessionTitle) || p.sessionTitle.trim()
      : "";
  // The same Session target resolution the In-App Toast uses; props are only fallbacks.
  const target = resolveSessionTarget(
    snapshot,
    { terminal, paneId: p.paneId ?? null },
    {
      tr,
      fallbacks: {
        machine: p.machine,
        workspaceKey: p.workspaceKey,
        workspaceName: p.workspaceName,
        accentKey: p.accentKey,
        branch: p.branch,
        program: p.program,
        sessionTitle: payloadTitle || null,
        lastResortTitle: terminal,
        paneId: p.paneId,
        tabId: p.tabId,
        spaceId: p.spaceId,
      },
    },
  );
  const { ctx, workspaceKey, workspaceName, accentKey, branch, machine, program, sessionTitle } =
    target;
  const status = target.ended ? "ended" : target.status || normalizeStatus(p.status);

  const agentSince =
    positiveTimestamp(ctx.directAgent?.since) ??
    positiveTimestamp(ctx.ownerAgent?.since);

  let elapsedLabel = null;
  let needsLiveTick = false;
  if (status === "working") {
    const since =
      agentSince ??
      positiveTimestamp(ctx.matchedTab?.working_since) ??
      positiveTimestamp(ctx.directTerminal?.status_ms) ??
      positiveTimestamp(ctx.matchedTab?.changed_at) ??
      positiveTimestamp(ctx.matchedTab?.settled_at);
    if (since !== null) {
      needsLiveTick = true;
      if (now > since) {
        elapsedLabel = formatElapsedDuration(now - since);
      }
    }
  } else if (status === "blocked") {
    const since =
      agentSince ??
      positiveTimestamp(ctx.directTerminal?.status_ms) ??
      positiveTimestamp(ctx.matchedTab?.changed_at) ??
      positiveTimestamp(ctx.matchedTab?.settled_at) ??
      positiveTimestamp(ctx.matchedTab?.working_since);
    if (since !== null) {
      needsLiveTick = true;
      if (now > since) {
        elapsedLabel = formatElapsedDuration(now - since);
      }
    }
  } else if (status === "done") {
    const duration =
      positiveTimestamp(ctx.dockSession?.durationMs) ??
      positiveTimestamp(ctx.directTerminal?.duration_ms);
    if (duration !== null) {
      elapsedLabel = formatElapsedDuration(duration);
    } else if (positiveTimestamp(ctx.matchedTab?.working_since) !== null) {
      const workStart = ctx.matchedTab.working_since;
      const endTs =
        (agentSince !== null && agentSince >= workStart ? agentSince : null) ??
        (positiveTimestamp(ctx.matchedTab?.changed_at) !== null &&
        ctx.matchedTab.changed_at >= workStart
          ? ctx.matchedTab.changed_at
          : null) ??
        (positiveTimestamp(ctx.matchedTab?.settled_at) !== null &&
        ctx.matchedTab.settled_at >= workStart
          ? ctx.matchedTab.settled_at
          : null) ??
        now;
      if (endTs > workStart) {
        elapsedLabel = formatElapsedDuration(endTs - workStart);
      }
    } else if (typeof p.elapsedLabel === "string" && p.elapsedLabel.trim()) {
      elapsedLabel = p.elapsedLabel.trim();
    } else {
      const doneSince =
        agentSince ??
        positiveTimestamp(ctx.matchedTab?.changed_at) ??
        positiveTimestamp(ctx.matchedTab?.settled_at);
      if (doneSince !== null && now > doneSince) {
        elapsedLabel = formatElapsedDuration(now - doneSince);
      }
    }
  }

  const osc = extractOscInfo(ctx.directTerminal, tr.locale);
  const rawPropKind =
    typeof p.oscKind === "string" && p.oscKind.trim()
      ? p.oscKind.trim()
      : typeof p.oscKindLabel === "string" && p.oscKindLabel.trim()
        ? p.oscKindLabel.trim()
        : null;
  const explicitBlockedKindRaw = osc.rawKind || rawPropKind || null;
  const explicitBlockedKindEn =
    osc.enKindLabel || formatBlockedKind(rawPropKind, DEFAULT_LOCALE) || null;
  const explicitBlockedKind =
    osc.kindLabel || formatBlockedKind(rawPropKind, tr.locale) || null;
  const blockedKindLabel =
    explicitBlockedKind || (status === "blocked" ? tr("peek.status.blocked") : null);
  const propBlockedMsg =
    typeof p.blockedMessage === "string" &&
    p.blockedMessage.trim() &&
    !isLocalizedFallbackValue(p.blockedMessage, "toast.detail.waitingForResponse")
      ? p.blockedMessage.trim()
      : null;
  const explicitBlockedMsg =
    osc.msg ||
    (typeof p.oscMsg === "string" && p.oscMsg.trim() ? p.oscMsg.trim() : null) ||
    propBlockedMsg;
  const tailKey =
    status === "blocked" ? computeTailTransitionKey(ctx.directTerminal, terminal) : null;
  const tailMap = snapshot?.tailTextByKey instanceof Map ? snapshot.tailTextByKey : null;
  const hasTailEntry = Boolean(tailKey && tailMap?.has(tailKey));
  let cachedTail = hasTailEntry
    ? stripLeadingKindPrefix(tailMap.get(tailKey) ?? "", explicitBlockedKindEn || blockedKindLabel)
    : null;
  if (cachedTail && blockedKindLabel && blockedKindLabel !== explicitBlockedKindEn) {
    cachedTail = stripLeadingKindPrefix(cachedTail, blockedKindLabel);
  }
  const blockedMessage =
    explicitBlockedMsg ||
    cachedTail ||
    (status === "blocked" ? tr("toast.detail.waitingForResponse") : null);
  const needsTailRead = Boolean(
    status === "blocked" && !explicitBlockedMsg && terminal && tailKey && !hasTailEntry,
  );

  const { spaceId, tabId, paneId, rawFolder } = target;
  const isChildTerminal = Boolean(
    terminal &&
      !ctx.directPane &&
      (Boolean(ctx.directTerminal?.parent) || Boolean(p.isChildTerminal) || Boolean(p.promoteEligible)),
  );
  const canPromoteToSession = Boolean(isChildTerminal && terminal);

  return {
    p,
    tr,
    ctx,
    overlayId: p.overlay ?? null,
    terminal,
    workspaceKey,
    workspaceName,
    accentKey,
    branch,
    machine,
    program,
    sessionTitle,
    status,
    statusLabel: tr(STATUS_LABEL_KEYS[status]),
    statusToken: statusToken(status),
    elapsedLabel,
    needsLiveTick,
    spaceId,
    tabId,
    paneId,
    isChildTerminal,
    canPromoteToSession,
    rawFolder,
    osc,
    explicitBlockedKindRaw,
    explicitBlockedKind,
    explicitBlockedMsg,
    cachedTail,
    blockedKindLabel,
    blockedMessage,
    tailKey,
    needsTailRead,
  };
}

export function resolvePeekHeaderViewModel(headerProps = {}, snapshot = {}, locale = undefined) {
  const s = resolveCommonPeekState(headerProps, snapshot, locale);
  const { tr } = s;
  const tooltipParts = [s.workspaceName];
  if (s.branch) tooltipParts.push(`⎇ ${s.branch}`);
  if (s.machine) tooltipParts.push(s.machine);
  if (s.sessionTitle && s.sessionTitle !== s.workspaceName) tooltipParts.push(s.sessionTitle);

  return {
    locale: tr.locale,
    overlayId: s.overlayId,
    terminal: s.terminal,
    workspaceKey: s.workspaceKey,
    workspaceName: s.workspaceName,
    accentKey: s.accentKey,
    branch: s.branch,
    machine: s.machine,
    program: s.program,
    sessionTitle: s.sessionTitle,
    status: s.status,
    statusLabel: s.statusLabel,
    statusToken: s.statusToken,
    elapsedLabel: s.elapsedLabel,
    needsLiveTick: s.needsLiveTick,
    blockedKindLabel: s.blockedKindLabel,
    blockedMessage: s.blockedMessage,
    oscKind: s.explicitBlockedKindRaw,
    oscKindLabel: s.explicitBlockedKind,
    oscMsg: s.explicitBlockedMsg,
    spaceId: s.spaceId,
    tabId: s.tabId,
    paneId: s.paneId,
    isChildTerminal: s.isChildTerminal,
    canPromoteToSession: s.canPromoteToSession,
    focusTooltip: tr("peek.action.focusTooltip"),
    promoteTooltip: tr("drag.action.promoteSession"),
    collapseTooltip: tr("peek.action.collapseTooltip"),
    closeTooltip: tr("peek.action.closeTooltip"),
    tooltip: tooltipParts.join(" · "),
  };
}

/** Shared key: the Peek Window bodies' corrected statuses (owned by Agent Status). */
export { PEEK_FEED_STATUS_KEY };

/** The status map with `terminal`'s entry set (or removed when `status` is null). */
export function updatePeekStatusOverrides(map, terminal, status) {
  const key = typeof terminal === "string" ? terminal.trim() : "";
  const prev = map && typeof map === "object" && !Array.isArray(map) ? map : {};
  if (!key) return prev;
  const next = { ...prev };
  const recognized = recognizeStatus(status);
  if (recognized) next[key] = recognized;
  else delete next[key];
  return next;
}

/**
 * The header's view model with its body's corrected status applied (an agent whose status
 * hooks don't report still shows Working / Needs you). `overrides`: the shared
 * `{ [terminal]: status }` map; only this header's terminal entry counts.
 */
export function applyPeekStatusOverride(vm, overrides, locale = undefined) {
  const correction = peekCorrectionFor(overrides, vm?.terminal);
  if (!correction) return vm;
  const { status, token } = resolveAgentStatus(vm.status, { correction });
  if (status === vm.status) return vm;
  const tr = createTranslator(locale ?? vm.locale);
  return {
    ...vm,
    status,
    statusLabel: tr(STATUS_LABEL_KEYS[status]),
    statusToken: token,
    elapsedLabel: null,
    needsLiveTick: false,
    blockedKindLabel: status === "blocked" ? tr("peek.status.blocked") : null,
  };
}

export function resolvePeekBodyViewModel(bodyProps = {}, snapshot = {}, locale = undefined) {
  const s = resolveCommonPeekState(bodyProps, snapshot, locale);
  const { tr } = s;
  const blocked = s.status === "blocked";
  return {
    locale: tr.locale,
    overlayId: s.overlayId,
    terminal: s.terminal,
    machine: s.machine,
    program: s.program,
    spaceId: s.spaceId,
    tabId: s.tabId,
    paneId: s.paneId,
    status: s.status,
    statusToken: s.statusToken,
    blockedKindLabel: blocked ? s.blockedKindLabel || tr("peek.status.blocked") : null,
    blockedMessage: blocked ? s.blockedMessage : null,
    blockedMessageIsFallback: Boolean(blocked && !s.explicitBlockedMsg && !s.cachedTail),
    oscMsg: s.osc?.msg || null,
    elapsedLabel: s.elapsedLabel,
    tailKey: blocked ? s.tailKey : null,
    needsTailRead: blocked ? s.needsTailRead : false,
  };
}

/**
 * Extract concise, readable tail lines from a terminal screen read for a blocked Peek card.
 * Strips ANSI escapes and box borders; when `stripMenu` is true, slices the prompt lines above
 * the trailing numbered choice menu so the prompt/command isn't duplicated with the choice rows.
 */
export function extractBlockedScreenTail(
  screenText,
  { stripMenu = false, maxLines = 4, maxChars = 280 } = {},
) {
  if (typeof screenText !== "string" || !screenText.trim()) return null;
  const cleaned = cleanScreenText(screenText.replace(BLOCKED_ANSI_RE, "").replace(/\r/g, ""));
  if (!cleaned) return null;
  let lines = cleaned.split("\n");

  if (stripMenu) {
    let menuStart = -1;
    let runStart = -1;
    let runLen = 0;
    let lastIdx = -10;
    for (let i = 0; i < lines.length; i += 1) {
      const m = BLOCKED_MENU_LINE_RE.exec(lines[i]);
      if (m) {
        const n = Number(m[1]);
        if (n === 1) {
          if (runLen >= 2) menuStart = runStart;
          runStart = i;
          runLen = 1;
        } else if (runLen > 0 && n === runLen + 1) {
          runLen += 1;
        } else {
          if (runLen >= 2) menuStart = runStart;
          runStart = -1;
          runLen = 0;
        }
        lastIdx = i;
        continue;
      }
      if (runLen > 0 && i === lastIdx + 1 && /^\s{3,}\S/.test(lines[i])) {
        lastIdx = i;
        continue;
      }
      if (runLen >= 2) menuStart = runStart;
      runStart = -1;
      runLen = 0;
    }
    if (runLen >= 2) menuStart = runStart;
    if (menuStart > 0) {
      lines = lines.slice(0, menuStart);
    } else if (menuStart === 0) {
      lines = [];
    }
  }

  const nonEmpty = lines
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0 && !BARE_PROMPT_LINE_RE.test(l));
  if (nonEmpty.length === 0) return null;

  const limit = Number.isInteger(maxLines) && maxLines > 0 ? maxLines : 4;
  let joined = nonEmpty.slice(-limit).join("\n");
  if (joined.length > maxChars) {
    joined = `${joined.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
  }
  return joined || null;
}

/**
 * Resolve the visible prompt text for a blocked Peek Window card so Approve/Reject never floats
 * over an empty void:
 * 1. Concrete `vm.blockedMessage` (OSC 7501 `report.msg` or cached `terminalRows`/`hc read` tail)
 * 2. `feed.interim` (live agent narration when no concrete OSC/tail message exists)
 * 3. Cleaned non-empty tail lines from `feed.screen` or `feed.blockedScreen`
 * 4. Localized fallback ("Waiting for your response") when no `feed.activity.detail` explains it
 */
export function resolveBlockedPromptMessage(vm = {}, feed = {}) {
  if (vm?.status !== "blocked") return null;

  const rawVmMsg = typeof vm.blockedMessage === "string" ? vm.blockedMessage.trim() : "";
  const isGenericFallback =
    Boolean(vm.blockedMessageIsFallback) ||
    isLocalizedFallbackValue(rawVmMsg, "toast.detail.waitingForResponse");

  if (rawVmMsg && !isGenericFallback) {
    return rawVmMsg;
  }

  const interim = typeof feed?.interim === "string" ? feed.interim.trim() : "";
  if (interim) {
    return interim;
  }

  const hasMenu = Array.isArray(feed?.menu) && feed.menu.length > 0;
  const screenTail =
    extractBlockedScreenTail(feed?.screen, { stripMenu: hasMenu }) ||
    extractBlockedScreenTail(feed?.blockedScreen, { stripMenu: hasMenu });
  if (screenTail) {
    return screenTail;
  }

  if (typeof feed?.activity?.detail === "string" && feed.activity.detail.trim()) {
    return null;
  }

  return rawVmMsg || t(vm?.locale ?? DEFAULT_LOCALE, "toast.detail.waitingForResponse");
}

/**
 * Adapt an `openOverlay` Peek spec's height (and bottom-anchored `at.y`) for blocked permission
 * cards (e.g., when adjusting an already-built spec for a known `menuCount` or `hasLongReply`).
 */
export function applyAdaptivePeekHeight(spec, meta = {}, viewportLogical = null, options = {}) {
  if (!spec || typeof spec !== "object") return spec;

  const desiredHeight = computeAdaptivePeekHeight(meta, options);
  const vh = Number(viewportLogical?.height);
  const hasHeight = Number.isFinite(vh) && vh > 0;
  const clampedHeight = hasHeight
    ? Math.max(1, Math.min(desiredHeight, Math.floor(vh * SPEC_PEEK_WINDOW_MAX_HEIGHT_RATIO)))
    : desiredHeight;

  if (clampedHeight === spec.height) return spec;

  let nextAt = spec.at;
  if (spec.at && hasHeight) {
    const rawZoom = Number(options?.zoom);
    const scale = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
    const cascadeSlot =
      Math.floor(Math.max(0, Number(options?.cascadeIndex) || 0)) % SPEC_PEEK_WINDOW_CASCADE_MOD;
    const cascadeOffset = cascadeSlot * SPEC_PEEK_WINDOW_CASCADE_STEP;
    const logicalY = Math.max(
      SPEC_PEEK_WINDOW_MIN_MARGIN,
      Math.round(vh - clampedHeight - SPEC_PEEK_WINDOW_MARGIN_BOTTOM - cascadeOffset),
    );
    nextAt = { x: spec.at.x, y: Math.round(logicalY * scale) };
  }

  const rawZoom = Number(options?.zoom);
  const scale = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
  // Keep the body's record of its window (see buildPeekOverlaySpec) in step with the new size.
  const children = Array.isArray(spec.layout?.children)
    ? spec.layout.children.map((child) => {
        const props = child?.content?.props;
        if (props?.role !== SPEC_PEEK_BODY_ROLE || !props.frame) return child;
        const frame = nextAt
          ? { x: Math.round(nextAt.x / scale), y: Math.round(nextAt.y / scale), height: clampedHeight }
          : { ...props.frame, height: clampedHeight };
        return { ...child, content: { ...child.content, props: { ...props, frame } } };
      })
    : null;

  return {
    ...spec,
    height: clampedHeight,
    ...(nextAt ? { at: nextAt } : {}),
    ...(children ? { layout: { ...spec.layout, children } } : {}),
  };
}

// The least time between two resize reopens of one Peek Window: a status that flaps between
// blocked and working can't keep reopening it. A resize held back here runs on the next read.
export const PEEK_RESIZE_MIN_INTERVAL_MS = 1500;

/**
 * The Peek Window's top-left in logical px, from the on-screen bounds (window px) of its header
 * or body block, as a mouse event reports them. Null when the bounds or role are unknown.
 */
export function peekFrameFromBounds(bounds, role, zoom = 1) {
  const x = Number(bounds?.x);
  const y = Number(bounds?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const scale = Number(zoom) > 0 ? Number(zoom) : 1;
  const top = SPEC_PEEK_WINDOW_BORDER_WIDTH + SPEC_PEEK_WINDOW_PADDING_Y;
  const insetY =
    role === SPEC_PEEK_HEADER_ROLE
      ? top
      : role === SPEC_PEEK_BODY_ROLE
        ? top + SPEC_PEEK_HEADER_HEIGHT + SPEC_PEEK_WINDOW_GAP
        : null;
  if (insetY === null) return null;
  return {
    x: Math.round(x / scale - SPEC_PEEK_WINDOW_BORDER_WIDTH - SPEC_PEEK_WINDOW_PADDING_X),
    y: Math.round(y / scale - insetY),
  };
}

/**
 * Re-size an open Peek Window to its Session's state: the height for the parsed menu's
 * choices while blocked, and the non-blocked height once the menu has been answered. `props` is
 * the body's own props (what the window was built from: `frame`, plus `menuCount` / `resizedAt`
 * once resized). `frame` (`{ x, y }`, logical px), when given, is where the window is now (seen
 * by a pointer move after a drag) and overrides `props.frame`.
 *
 * Herdr keeps a window in place when it reopens under the same key and ignores `at` (seen live),
 * so a resize grows or shrinks from the top edge. When the new height would cross the bottom of
 * the viewport, the window has to move up: `move` is then true and the caller closes the window
 * before reopening it, keeping its bottom edge. Returns `{ spec, move }`, or null when the height
 * wouldn't change, the menu isn't read yet, the Session ended, the viewport is unknown, or the
 * last resize was under `PEEK_RESIZE_MIN_INTERVAL_MS` ago.
 */
export function resolvePeekResize(
  props = {},
  {
    status = null,
    menuCount = 0,
    viewport = null,
    zoom = 1,
    openPips = [],
    draft = null,
    frame = null,
    pipToken = null,
    now = Date.now(),
  } = {},
) {
  if (!status || status === "ended") return null;
  const blocked = status === "blocked";
  const count = blocked ? Math.max(0, Math.floor(Number(menuCount) || 0)) : 0;
  // Blocked, but the menu isn't read yet: keep the window until it is.
  if (blocked && !count) return null;
  if (!(Number(viewport?.width) > 0 && Number(viewport?.height) > 0)) return null;
  const terminal = typeof props?.terminal === "string" ? props.terminal.trim() : "";
  if (!terminal) return null;
  const resizedAt = Number(props?.resizedAt) || 0;
  if (resizedAt && now - resizedAt < PEEK_RESIZE_MIN_INTERVAL_MS) return null;

  const heightFor = (meta, choices) =>
    computeSpecPeekWindowGeometry(viewport, {
      baseHeight: computeAdaptivePeekHeight(meta, { menuCount: choices }),
    }).height;
  const meta = { ...props, status };
  const nextHeight = heightFor(meta, count);
  const opened = props?.frame ?? null;
  const currentHeight =
    Number(opened?.height) > 0 ? Math.round(Number(opened.height)) : heightFor(props, props?.menuCount);
  if (currentHeight === nextHeight) return null;

  const seen = Number.isFinite(Number(frame?.x)) && Number.isFinite(Number(frame?.y)) ? frame : null;
  const known = seen ?? opened;
  const fx = Number(known?.x);
  const fy = Number(known?.y);
  let place = null;
  let move = false;
  if (Number.isFinite(fx) && Number.isFinite(fy)) {
    const bottomLimit = viewport.height - SPEC_PEEK_WINDOW_MIN_MARGIN;
    let y = Math.round(fy);
    if (y + nextHeight > bottomLimit) {
      // Keep the bottom edge (clamped inside the viewport) by moving the window up.
      const bottom = Math.min(bottomLimit, Math.round(fy + currentHeight));
      y = Math.max(SPEC_PEEK_WINDOW_MIN_MARGIN, bottom - nextHeight);
      move = y !== Math.round(fy);
    }
    place = { x: Math.round(Math.max(0, fx)), y };
  }

  const scale = Number(zoom) > 0 ? Number(zoom) : 1;
  const index = Array.isArray(openPips) ? openPips.indexOf(terminal) : -1;
  const spec = buildSpecPeekOverlaySpec(meta, viewport, {
    zoom,
    cascadeIndex: Math.max(0, index),
    menuCount: count,
    draft: typeof draft === "string" ? draft : null,
    pipToken,
    resizedAt: now,
    ...(place ? { frame: place } : {}),
  });
  if (!spec) return null;
  if (place) spec.at = { x: Math.round(place.x * scale), y: Math.round(place.y * scale) };
  return { spec, move };
}

/** `resolvePeekResize`'s spec alone (null when there is nothing to reopen). */
export function resolvePeekResizeSpec(props = {}, options = {}) {
  return resolvePeekResize(props, options)?.spec ?? null;
}

/**
 * Resolve what pressing Enter / submitting the composer does:
 * - Non-empty text (not ended): send reply text (with Esc prefix when blocked)
 * - Empty text + blocked: Approve (`enter`), or choice 1 when `menu` has numbered choices
 */
export function resolvePeekSubmitAction(rawText, { status = null, menu = [] } = {}) {
  if (status === "ended") return null;
  const text = typeof rawText === "string" ? rawText.trim() : "";
  if (text) {
    return { type: "reply", text, blocked: status === "blocked" };
  }
  if (status !== "blocked") return null;
  if (Array.isArray(menu) && menu.length > 0) {
    const firstKey = String(menu[0]?.key ?? "1").trim();
    if (/^\d$/.test(firstKey)) {
      return { type: "command", command: { kind: "choice", key: firstKey } };
    }
  }
  return { type: "command", command: { kind: "key", key: "enter" } };
}

/**
 * Resolve keyboard shortcuts in the Peek Window body:
 * - Cmd+W: always closes the Peek Window
 * - Escape when blocked + empty composer: Reject (`esc` key to terminal, never closes window)
 * - Escape when blocked + non-empty composer: clear draft input (does not close or reject)
 * - Escape when non-blocked: closes the Peek Window
 * - Enter/Return when blocked + empty composer: Approve (or choice 1 if menu)
 * - Digits 1-9 when blocked + empty composer: matching `menu` choice
 */
export function resolvePeekKeyAction(event, { status = null, hasText = false, menu = [] } = {}) {
  const key = String(event?.key ?? "").toLowerCase();
  if (!key) return null;
  const mods = event?.modifiers ?? {};

  if (key === "w" && mods.platform && !mods.alt && !mods.control) {
    return { type: "close" };
  }

  if (key === "escape" && !mods.platform && !mods.control && !mods.alt) {
    if (status === "blocked") {
      return hasText
        ? { type: "clear-input" }
        : { type: "command", command: { kind: "key", key: "esc" } };
    }
    return { type: "close" };
  }

  if (
    (key === "enter" || key === "return") &&
    !mods.shift &&
    !mods.alt &&
    !mods.control &&
    !mods.platform
  ) {
    if (status === "blocked" && !hasText) {
      if (Array.isArray(menu) && menu.length > 0) {
        const firstKey = String(menu[0]?.key ?? "1").trim();
        if (/^\d$/.test(firstKey)) {
          return { type: "command", command: { kind: "choice", key: firstKey } };
        }
      }
      return { type: "command", command: { kind: "key", key: "enter" } };
    }
    return null;
  }

  if (/^[1-9]$/.test(key) && !mods.alt && !mods.control && !mods.platform) {
    if (status === "blocked" && !hasText && Array.isArray(menu) && menu.length > 0) {
      const matched = menu.find((c) => String(c?.key ?? "").trim() === key);
      if (matched) {
        return { type: "command", command: { kind: "choice", key } };
      }
    }
  }

  return null;
}

/**
 * Intercept a single digit (`1`-`9`) typed into a previously empty composer while a blocked
 * numbered menu is showing, so pressing `1`-`9` while `Input` has focus fires the matching
 * menu choice instead of inserting a literal digit.
 */
export function resolvePeekBlockedDigitInput(
  rawValue,
  prevHasText,
  { status = null, menu = [] } = {},
) {
  if (prevHasText || status !== "blocked" || !Array.isArray(menu) || menu.length === 0) {
    return null;
  }
  const value = typeof rawValue === "string" ? rawValue : "";
  if (!/^[1-9]$/.test(value)) return null;
  const matched = menu.find((c) => String(c?.key ?? "").trim() === value);
  return matched ? { kind: "choice", key: value } : null;
}

export function buildCollapsedToastPayload(vm = {}) {
  const terminal = typeof vm?.terminal === "string" && vm.terminal.trim() ? vm.terminal.trim() : null;
  const paneId = typeof vm?.paneId === "string" && vm.paneId.trim() ? vm.paneId.trim() : null;
  const status = normalizeStatus(vm?.status);
  const level =
    status === "blocked" ? "warning" : status === "done" ? "success" : "info";
  const action = paneId
    ? { name: "pane.focus", args: { pane: paneId } }
    : terminal
      ? { name: "agent.focus", args: { terminal } }
      : null;

  const rawBlockedMsg =
    typeof vm?.oscMsg === "string" && vm.oscMsg.trim()
      ? vm.oscMsg.trim()
      : typeof vm?.blockedMessage === "string" &&
          !isLocalizedFallbackValue(vm.blockedMessage, "toast.detail.waitingForResponse")
        ? vm.blockedMessage.trim()
        : null;
  const explicitOscKind =
    typeof vm?.oscKind === "string" && vm.oscKind.trim() ? vm.oscKind.trim() : null;
  const explicitOscKindLabel =
    typeof vm?.oscKindLabel === "string" && vm.oscKindLabel.trim()
      ? vm.oscKindLabel.trim()
      : typeof vm?.blockedKindLabel === "string" &&
          !isLocalizedFallbackValue(vm.blockedKindLabel, "peek.status.blocked") &&
          !isLocalizedFallbackValue(vm.blockedKindLabel, "toast.status.needsYou")
        ? vm.blockedKindLabel.trim()
        : null;
  const body = status === "blocked" && rawBlockedMsg ? rawBlockedMsg : "";

  const tr = createTranslator(vm?.locale);
  return {
    title: vm?.sessionTitle || vm?.program?.name || tr("toast.fallback.session"),
    body,
    level,
    timeout: status === "blocked" ? 8_000 : 5_000,
    action,
    previewSession: {
      status,
      allowTailRead: status === "blocked" && !rawBlockedMsg,
      oscKind: status === "blocked" ? explicitOscKind : null,
      oscKindLabel: status === "blocked" ? explicitOscKindLabel : null,
      oscMsg: status === "blocked" ? rawBlockedMsg : null,
      workspaceName: vm?.workspaceName || null,
      accentKey: vm?.accentKey ?? null,
      branch: vm?.branch ?? null,
      machine: normalizeRemoteMachine(vm?.machine),
      sessionTitle: vm?.sessionTitle || null,
      program: vm?.program ?? null,
      terminal,
      paneId,
      spaceId: vm?.spaceId ?? null,
      tabId: vm?.tabId ?? null,
    },
  };
}

export function executePeekCollapse(overlayId, vm = {}, host = {}) {
  const payload = buildCollapsedToastPayload(vm);
  if (typeof host.enqueueToast === "function") {
    host.enqueueToast(payload);
  }
  if (overlayId && typeof host.closeOverlay === "function") {
    host.closeOverlay(overlayId);
  }
  return payload;
}

/**
 * Run `hc` calls in order, stopping at the first failure. `env.pauseMs` waits between calls
 * (an Esc needs a beat to close a menu before the reply goes in).
 */
export async function executePeekHc(commands, host = {}, env = {}) {
  if (env?.checking || env?.hasWindow === false || typeof host?.hc !== "function") {
    return { ok: false, error: null };
  }
  const locale = env?.locale ?? DEFAULT_LOCALE;
  const list = Array.isArray(commands) ? commands.filter((c) => Array.isArray(c) && c.length) : [];
  if (!list.length) return { ok: false, error: t(locale, "peek.error.sendFailed") };
  for (let i = 0; i < list.length; i += 1) {
    if (i > 0 && typeof host.sleep === "function" && env?.pauseMs > 0) {
      await host.sleep(env.pauseMs);
    }
    try {
      const res = await host.hc(list[i]);
      if (res?.code !== 0) {
        const stderr = typeof res?.stderr === "string" ? res.stderr.trim() : "";
        return {
          ok: false,
          error: stderr || t(locale, "peek.error.hcExited", { code: res?.code ?? "err" }),
        };
      }
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err ?? t(locale, "peek.error.sendFailed")) };
    }
  }
  return { ok: true, error: null };
}

export function executePeekFocus(overlayId, targets = {}, host = {}) {
  // CRITICAL (herdr.d.ts:278): `pane.focus { terminal }` prefers a visible layout
  // terminal block over a model pane. Always close the PiP overlay FIRST, then
  // focus the real Workspace Space/Tab/Pane (with `agent.focus` fallback).
  if (overlayId && typeof host.closeOverlay === "function") {
    host.closeOverlay(overlayId);
  }
  if (typeof host.run !== "function") return;

  const { spaceId, tabId, paneId, terminal } = targets ?? {};
  if (spaceId) {
    host.run("space.select", { id: spaceId });
  }
  if (tabId) {
    host.run("tab.select", { id: tabId });
  }
  if (paneId) {
    host.run("pane.focus", { pane: paneId });
  } else if (terminal) {
    host.run("agent.focus", { terminal });
  }
}

export function executePeekPromote(overlayId, targets = {}, host = {}) {
  const terminal =
    typeof targets?.terminal === "string" && targets.terminal.trim()
      ? targets.terminal.trim()
      : null;
  if (!terminal) return false;
  if (overlayId && typeof host.closeOverlay === "function") {
    host.closeOverlay(overlayId);
  }
  if (typeof host.run !== "function") return false;
  host.run("terminal.keep", { terminal, place: "tab" });
  return true;
}

export function resolvePreviewPeekTarget(snapshot = {}, args = {}) {
  const terminals = Array.isArray(snapshot?.terminals) ? snapshot.terminals : [];
  const panes = Array.isArray(snapshot?.panes) ? snapshot.panes : [];
  const focusedTerminal = snapshot?.focused?.terminal ?? null;
  const focusedPane = snapshot?.focused?.pane ?? null;

  let chosenTerminal =
    typeof args?.terminal === "string" && args.terminal.trim() ? args.terminal.trim() : null;
  let chosenPane = null;

  if (chosenTerminal) {
    chosenPane = panes.find((p) => p?.terminal === chosenTerminal) ?? null;
  } else {
    const termStatusByAddr = new Map();
    for (const t of terminals) {
      if (t?.address) termStatusByAddr.set(t.address, recognizeStatus(t.status));
    }
    const paneStatus = (p) => termStatusByAddr.get(p.terminal) || normalizeStatus(p.status);
    const livePanes = panes.filter((p) => typeof p?.terminal === "string" && p.terminal.trim());
    const unfocusedPanes = livePanes.filter(
      (p) => p.pane !== focusedPane && p.terminal !== focusedTerminal,
    );
    const pool = unfocusedPanes.length > 0 ? unfocusedPanes : livePanes;
    chosenPane = pool.slice().sort((a, b) => compareUrgency(paneStatus(a), paneStatus(b)))[0] ?? null;
    if (chosenPane) {
      chosenTerminal = chosenPane.terminal;
    } else {
      const liveTerms = terminals.filter(
        (t) => typeof t?.address === "string" && t.address.trim() && !isTerminalEnded(t),
      );
      const chosenTerm =
        liveTerms.find((t) => t.address !== focusedTerminal) ?? liveTerms[0] ?? null;
      chosenTerminal = chosenTerm?.address ?? null;
    }
  }

  if (!chosenTerminal) return null;

  const vm = resolvePeekHeaderViewModel(
    {
      terminal: chosenTerminal,
      paneId: chosenPane?.pane ?? null,
    },
    snapshot,
  );

  return {
    terminal: chosenTerminal,
    workspaceKey: vm.workspaceKey,
    workspaceName: vm.workspaceName,
    accentKey: vm.accentKey,
    branch: vm.branch,
    machine: vm.machine,
    program: vm.program,
    sessionTitle: vm.sessionTitle,
    spaceId: vm.spaceId,
    tabId: vm.tabId,
    paneId: vm.paneId,
    status: vm.status,
    elapsedLabel: vm.elapsedLabel,
    oscKind: vm.oscKind,
    oscKindLabel: vm.oscKindLabel,
    oscMsg: vm.oscMsg,
  };
}
