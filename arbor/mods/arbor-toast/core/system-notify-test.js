// Pure GPUI-free runner for `arbor-toast.test-system-notification` (ADR 0015).
// Invokes `systemNotifier.sendTest(...)` with localized copy from Arbor's active Locale Catalog
// and publishes monotonic status records to `SYSTEM_NOTIFY_TEST_STATUS_KEY`.

import { createTranslator } from "./i18n.js";
import { SYSTEM_NOTIFY_TEST_STATUS_KEY } from "./system-notify.js";

export { SYSTEM_NOTIFY_TEST_STATUS_KEY };
export const TEST_SYSTEM_NOTIFICATION_COMMAND = "test-system-notification";

function normalizeDetail(raw) {
  if (typeof raw !== "string") return null;
  const clean = raw.replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, 140) : null;
}

export function buildLocalizedTestNotificationPayload(locale) {
  const tr = createTranslator(locale);
  return {
    title: tr("toast.systemTest.title"),
    subtitle: tr("toast.systemTest.subtitle"),
    body: tr("toast.systemTest.body"),
  };
}

export function createSystemNotifyTestRunner({
  notifier,
  getNotifier = null,
  readLocale = () => "en",
  readStatus = () => null,
  publishStatus = () => {},
  now = () => Date.now(),
  isClosed = () => false,
} = {}) {
  const initialSeq = Number(readStatus?.()?.seq);
  let lastSeq = Number.isFinite(initialSeq) && initialSeq > 0 ? Math.floor(initialSeq) : 0;

  async function run() {
    if (isClosed()) return null;

    const currentSharedSeq = Number(readStatus?.()?.seq);
    if (Number.isFinite(currentSharedSeq) && currentSharedSeq > lastSeq) {
      lastSeq = Math.floor(currentSharedSeq);
    }
    const seq = ++lastSeq;

    const sendingRecord = {
      seq,
      status: "sending",
      detail: null,
      backend: null,
      at: now(),
    };
    publishStatus(sendingRecord);

    const locale = typeof readLocale === "function" ? readLocale() : "en";
    const payload = buildLocalizedTestNotificationPayload(locale);

    let result;
    try {
      const activeNotifier =
        notifier && !(typeof notifier.isClosed === "function" && notifier.isClosed())
          ? notifier
          : typeof getNotifier === "function"
            ? getNotifier()
            : notifier;
      if (!activeNotifier || typeof activeNotifier.sendTest !== "function") {
        result = { ok: false, state: "failed", backend: null, reason: "notifier-unavailable" };
      } else {
        result = await activeNotifier.sendTest(payload);
      }
    } catch (err) {
      result = {
        ok: false,
        state: "failed",
        backend: null,
        reason: typeof err?.message === "string" ? err.message : String(err),
      };
    }

    if (isClosed() || seq !== lastSeq) {
      return null;
    }

    let finalRecord;
    if (result?.ok === true || result?.state === "sent") {
      finalRecord = {
        seq,
        status: "sent",
        detail: null,
        backend: typeof result?.backend === "string" ? result.backend : null,
        at: now(),
      };
    } else if (result?.state === "unsupported") {
      finalRecord = {
        seq,
        status: "unsupported",
        detail: normalizeDetail(result?.reason),
        backend: typeof result?.backend === "string" ? result.backend : null,
        at: now(),
      };
    } else {
      finalRecord = {
        seq,
        status: "failed",
        detail: normalizeDetail(result?.reason),
        backend: typeof result?.backend === "string" ? result.backend : null,
        at: now(),
      };
    }

    publishStatus(finalRecord);
    return finalRecord;
  }

  return { run };
}
