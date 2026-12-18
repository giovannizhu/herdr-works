// Pure GPUI-free visual & interaction helpers for Account Manager views.
// Zero gpui-kit / gpui-base / herdr imports.

import { createTranslator } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");

export const PANEL_KEY_CONTEXT = "AccountManagerPanel";
export const POPUP_KEY_CONTEXT = "AccountManagerPopup";
export const PROFILE_INPUT_KEY_CONTEXT = "AccountManagerProfileInput";
export const PANEL_ACTIONS = Object.freeze({
  escape: "account_manager::EscapePanel",
  escapePopup: "account_manager::EscapePopup",
});
export const PROFILE_INPUT_ACTIONS = Object.freeze({
  escape: "account_manager::EscapeInput",
});

export const SPIN_FRAMES = Object.freeze(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]);
export const SPIN_FRAME_MS = 90;
export const COPY_FEEDBACK_MS = 2_000;

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export const BUSY_KEYS = Object.freeze({
  status: "busy.checking",
  quota: "busy.checking",
  create: "busy.creating",
  sync: "busy.syncing",
  use: "busy.switching",
  remove: "busy.removing",
  shim: "busy.updating",
  endpoint: "busy.saving",
  native: "busy.restoring",
});

export function hexAlpha(hex, alpha) {
  if (typeof hex !== "string" || !HEX.test(hex)) return hex;
  let body = hex.slice(1);
  if (body.length <= 4) body = [...body].map((c) => c + c).join("");
  const own = body.length === 8 ? parseInt(body.slice(6), 16) : 255;
  const scaled = Math.round((own * parseInt(alpha, 16)) / 255);
  return `#${body.slice(0, 6)}${scaled.toString(16).padStart(2, "0")}`;
}

export function profileInputKeyBindings() {
  return [
    {
      keystroke: "escape",
      action: PROFILE_INPUT_ACTIONS.escape,
      context: PROFILE_INPUT_KEY_CONTEXT,
    },
  ];
}

export function panelKeyBindings() {
  return [
    {
      keystroke: "escape",
      action: PANEL_ACTIONS.escape,
      context: PANEL_KEY_CONTEXT,
    },
    {
      keystroke: "escape",
      action: PANEL_ACTIONS.escapePopup,
      context: POPUP_KEY_CONTEXT,
    },
    ...profileInputKeyBindings(),
  ];
}

export function resolveSurfacePadding(isDialog) {
  return isDialog ? 16 : 12;
}

// How the panel frames itself. Embedded as an Arbor Settings tab
// (`props.embedded`), Arbor's dialog owns the frame, background, and Escape,
// so the panel drops its border and never closes that dialog.
export function resolvePanelShell(props) {
  const embedded = props?.embedded === true;
  const overlayId = typeof props?.overlay === "string" && props.overlay ? props.overlay : null;
  return {
    embedded,
    outerFrame: !embedded,
    background: embedded ? "popover" : "background",
    pad: resolveSurfacePadding(embedded || Boolean(overlayId)),
    escapeOverlayId: embedded ? null : overlayId,
  };
}

export function formatBusyLabel(busy, tr = DEFAULT_TR) {
  if (!busy) return "";
  const key = BUSY_KEYS[busy];
  return key ? tr(key) : tr("busy.working");
}

export function formatContextLine(snapshot, tr = DEFAULT_TR) {
  const h = snapshot?.activeHarness;
  if (!h) return "";
  const count = Number(h.accountCount) || 0;
  return tr("accounts.contextLine", {
    harness: h.displayName,
    count: tr.count("accounts.count", count),
  });
}

export function formatFooterStatus(snapshot, tr = DEFAULT_TR) {
  const autoLabel = snapshot?.settings?.autoQuota !== false ? tr("footer.autoOn") : tr("footer.autoOff");
  const age = snapshot?.lastQuotaAge || "";
  return age ? tr("footer.quotaUpdated", { age, auto: autoLabel }) : tr("footer.quotaNotFetched", { auto: autoLabel });
}

export function formatMachineOption(option, tr = DEFAULT_TR) {
  const layout = option?.layout || "ready";
  const isLoading = layout === "loading";
  const isOffline = layout === "unavailable";
  const machine = option?.machine ?? null;
  const rawLabel = typeof option?.label === "string" ? option.label : "";
  const label = machine === null && (!rawLabel || rawLabel === "Local") ? tr("machine.local") : (rawLabel || tr("machine.local"));
  return {
    key: String(option?.key || "local"),
    machine,
    label,
    statusText: isLoading ? tr("machine.loading") : isOffline ? tr("machine.offline") : "",
    isLoading,
    isOffline,
  };
}
