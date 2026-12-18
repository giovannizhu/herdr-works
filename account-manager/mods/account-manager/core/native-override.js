// Native Settings Override: routing keys in the Default Account's
// native settings.json replace its subscription for every session it
// launches. This single-owner module projects the warning for the Default card
// and Routing Health, and runs "Restore native settings" through the engine's
// `native restore` (Magpie's own restore of Claude Code's native settings).
// Account Manager never edits the native config itself.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).

import { NATIVE_RESTORE_MAGPIE, nativeRestoreArgs, parseNativeRestoreOutcome } from "./contract.js";
import { createTranslator, msg } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");

export const NATIVE_OVERRIDE_TEXT = DEFAULT_TR("nativeOverride.text");

function fileLabel(file, tr = DEFAULT_TR) {
  return file || tr("nativeOverride.defaultFile");
}

// The Default card's warning, or null when nothing overrides the subscription.
// contract.js keeps nativeOverride on the Default Account only, with keys.
export function projectNativeOverride(account, tr = DEFAULT_TR) {
  const ov = account?.nativeOverride;
  if (!ov) return null;
  const file = ov.settingsFile || "";
  return {
    file,
    keys: [...ov.keys],
    text: tr("nativeOverride.text"),
    canRestore: ov.restore === NATIVE_RESTORE_MAGPIE,
    guidance: tr("nativeOverride.guidance", { file: fileLabel(file, tr), keys: ov.keys.join("\n") }),
  };
}

// One-line Routing Health note, or null.
export function nativeOverrideNote(harness, tr = DEFAULT_TR) {
  const def = (harness?.accounts ?? []).find((a) => a?.isDefault);
  const ov = projectNativeOverride(def, tr);
  if (!ov) return null;
  return tr.count("nativeOverride.routingNote", ov.keys.length, { file: fileLabel(ov.file, tr) });
}

// "Restore native settings" for the active Harness on the selected Machine:
// runs `native restore` and returns the localized success or partial-restore
// notice descriptor after re-reading status.
export function restoreNativeSettings({ runCliMutation, harness, onProgress = null }) {
  return runCliMutation(
    "native",
    nativeRestoreArgs(harness),
    parseNativeRestoreOutcome,
    (parsed) =>
      parsed.result.nativeOverride
        ? { level: "warning", text: msg("notice.nativeRestoredPartial") }
        : { level: "success", text: msg("notice.nativeRestored") },
    { onProgress },
  );
}
