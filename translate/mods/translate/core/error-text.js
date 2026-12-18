// What each translation failure kind says to the user: the one owner of these sentences, shown
// by the Loupe's error strip, the Composer's status line, and Settings. GPUI-free.

import { DEFAULT_LOCALE, localizeMessage, msg } from "./i18n.js";

const KEYS = {
  setup: "error.setup",
  auth: "error.auth",
  quota: "error.quota",
  offline: "error.offline",
  "adc-expired": "error.adcExpired",
  unknown: "error.unknown",
};

/** Message descriptor for failure `kind` ("auth", "quota", ...) under `provider` ("v2" | "v3"). */
export function errorMessage(kind, provider = "v2") {
  // v3 has no key: a refusal there is about the project (API disabled, no permission, billing).
  if (kind === "auth" && provider === "v3") return msg("error.authV3");
  return msg(KEYS[kind] ?? KEYS.unknown);
}

/** The sentence for failure `kind` ("auth", "quota", ...) under `provider` ("v2" | "v3"). */
export function errorText(kind, provider = "v2", locale = DEFAULT_LOCALE) {
  return localizeMessage(locale, errorMessage(kind, provider));
}
