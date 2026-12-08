// Pure GPUI-free status projection for Arbor Settings -> General -> Notifications Test feedback.
// Zero gpui-kit / gpui-base / herdr dependencies.

import { createTranslator } from "./i18n.js";

// Above the worst-case macOS probe+fallback (4s + 4s) and Windows WinRT exec timeout (8s).
export const SYSTEM_NOTIFY_TEST_TIMEOUT_MS = 10_000;

/**
 * Resolve the inline status state + localized text for the Settings Notifications `Test` strip.
 * Ignores stale records emitted before the current Settings dialog opened (`minAt`), shows
 * immediate optimistic `sending` state between clicking `Test` and `arbor-toast` publishing its
 * next monotonic `seq`, and defensively times out to `failed` if no host responds within `timeoutMs`.
 */
export function resolveSystemNotificationTestFeedback(
  rawStatus,
  {
    minAt = null,
    pending = null,
    now = null,
    timeoutMs = SYSTEM_NOTIFY_TEST_TIMEOUT_MS,
    tr = null,
    locale = "en",
  } = {},
) {
  const translate = typeof tr === "function" ? tr : createTranslator(locale);
  const hasTimeoutClock =
    Number.isFinite(now) && Number.isFinite(timeoutMs) && timeoutMs > 0;
  const validStatus =
    rawStatus &&
    typeof rawStatus === "object" &&
    ["sending", "sent", "failed", "unsupported"].includes(rawStatus.status)
      ? rawStatus
      : null;

  const seq = validStatus && Number.isFinite(validStatus.seq) ? validStatus.seq : 0;
  const at = validStatus && Number.isFinite(validStatus.at) ? validStatus.at : 0;

  if (pending && typeof pending === "object") {
    const baseSeq = Number.isFinite(pending.baseSeq) ? pending.baseSeq : 0;
    const requestedAt = Number.isFinite(pending.requestedAt) ? pending.requestedAt : 0;
    const hasNewerStatus = Boolean(validStatus) && (seq > baseSeq || at >= requestedAt);
    if (!hasNewerStatus) {
      if (hasTimeoutClock && requestedAt > 0 && now - requestedAt >= timeoutMs) {
        return {
          state: "failed",
          text: translate("settings.notifications.test.failed", { detail: "timed out" }),
        };
      }
      return {
        state: "sending",
        text: translate("settings.notifications.test.sending"),
      };
    }
  }

  if (!validStatus || (Number.isFinite(minAt) && at < minAt)) {
    return {
      state: "idle",
      text: translate("settings.notifications.test.hint"),
    };
  }

  if (validStatus.status === "sending") {
    if (hasTimeoutClock && at > 0 && now - at >= timeoutMs) {
      return {
        state: "failed",
        text: translate("settings.notifications.test.failed", { detail: "timed out" }),
      };
    }
    return {
      state: "sending",
      text: translate("settings.notifications.test.sending"),
    };
  }
  if (validStatus.status === "sent") {
    return {
      state: "sent",
      text: translate("settings.notifications.test.sent"),
    };
  }
  if (validStatus.status === "unsupported") {
    return {
      state: "unsupported",
      text: translate("settings.notifications.test.unsupported"),
    };
  }

  const detail =
    typeof validStatus.detail === "string" && validStatus.detail.trim()
      ? validStatus.detail.trim()
      : null;
  return {
    state: "failed",
    text: detail
      ? translate("settings.notifications.test.failed", { detail })
      : translate("settings.notifications.test.failedGeneric"),
  };
}
