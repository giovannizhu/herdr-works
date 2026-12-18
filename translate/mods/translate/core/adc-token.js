// gcloud Application Default Credentials for Cloud Translation v3: a Bearer token printed by
// `gcloud auth application-default print-access-token`, kept in memory only (never on disk) and
// reused for about 50 minutes (Google's tokens live 60). GPUI-free: `exec` and the clock are
// injected. A failed attempt is reported, never retried: the next attempt is the user's Retry.

const TOKEN_TTL_MS = 50 * 60 * 1000;
const EXEC_TIMEOUT_MS = 15000;
const PRINT_TOKEN = ["auth", "application-default", "print-access-token"];

/** Why gcloud could not give a token: `gcloud-missing` or `adc-expired`. */
export class AdcError extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

/**
 * `createAdcToken({ exec, now? })`
 * - `exec(command, args, options)`: herdr.exec; always run on this device (`on: null`).
 * - `token()`: the cached token, or a fresh one; rejects with an AdcError.
 * - `invalidate()`: forgets the cached token (Google rejected it).
 * - `test()`: asks gcloud now; `{ ok: true }` or `{ ok: false, reason }`. Never returns the token.
 */
export function createAdcToken({ exec, now = () => Date.now() }) {
  let cached = null; // { value, expiresAt }

  async function mint() {
    let result;
    try {
      result = await exec("gcloud", PRINT_TOKEN, { on: null, timeout: EXEC_TIMEOUT_MS });
    } catch (error) {
      const missing = /no such file|not found|cannot run/i.test(String(error?.message ?? error));
      throw new AdcError(missing ? "gcloud-missing" : "adc-expired");
    }
    const value = String(result?.stdout ?? "").trim().split(/\s+/).pop() ?? "";
    if (result?.code !== 0 || !value) throw new AdcError("adc-expired");
    cached = { value, expiresAt: now() + TOKEN_TTL_MS };
    return value;
  }

  return {
    async token() {
      if (cached && now() < cached.expiresAt) return cached.value;
      cached = null;
      return mint();
    },
    invalidate() {
      cached = null;
    },
    async test() {
      try {
        await mint();
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error instanceof AdcError ? error.reason : "adc-expired" };
      }
    },
  };
}
