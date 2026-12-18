// Which surface an arbor-status instance renders, decided once from its props. Pure and GPUI-free.
//   composer        Arbor Settings embeds it as the Bars & Detectors Settings Extension body (ADR 0017)
//   dialog          `mod.open {name: "arbor-status"}` shows it as the standalone composer dialog (ADR 0019)
//   machine-summary / account-usage   the status bar's own popups
//   bar             the layout's status block

import { ARBOR_SIDEBAR_MOD, mountsMod } from "./layout-mounts.js";

export const ARBOR_SETTINGS_TAB_MODE = "arbor-settings-tab";

export const STATUS_ROLE = Object.freeze({
  BAR: "bar",
  COMPOSER: "composer",
  DIALOG: "dialog",
  // The popup roles double as the `overlayMode` prop their overlay is opened with.
  MACHINE_SUMMARY: "machine-summary",
  ACCOUNT_USAGE: "account-usage",
});
const POPUP_ROLES = new Set([STATUS_ROLE.MACHINE_SUMMARY, STATUS_ROLE.ACCOUNT_USAGE]);

function isEmbedded(props) {
  return Boolean(props) && (props.embedded === true || props.overlayMode === ARBOR_SETTINGS_TAB_MODE);
}

export function resolveStatusRole(initProps = null, liveProps = null) {
  if (isEmbedded(liveProps) || isEmbedded(initProps)) return STATUS_ROLE.COMPOSER;
  const mode = liveProps?.overlayMode ?? initProps?.overlayMode ?? null;
  if (POPUP_ROLES.has(mode)) return mode;
  return liveProps?.overlay || initProps?.overlay ? STATUS_ROLE.DIALOG : STATUS_ROLE.BAR;
}

/** The status bar's own popups (Multi-Machine Summary, Account Usage). */
export function isPopupRole(role) {
  return POPUP_ROLES.has(role);
}

/** The composer renders in both the embedded Settings Extension and the standalone dialog. */
export function rendersComposer(role) {
  return role === STATUS_ROLE.COMPOSER || role === STATUS_ROLE.DIALOG;
}

/**
 * The status bar draws the composer gear only when the shown layout mounts no `arbor-sidebar`:
 * Arbor's sidebar already opens Arbor Settings. An unknown layout shows no gear.
 */
export function shouldShowComposerGear(layout) {
  if (!layout || typeof layout !== "object") return false;
  return !mountsMod(layout, ARBOR_SIDEBAR_MOD);
}
