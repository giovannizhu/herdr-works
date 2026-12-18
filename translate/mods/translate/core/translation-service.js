// Translation Service (Seam B): turns translation requests into translated text through Google
// Cloud Translation, with Shielded Spans protected and results cached. GPUI-free: `fetch`, the
// credentials, the cache, and the timeout are injected, so tests never reach the network.

import { bodiesOf, withPrefixes } from "./line-structure.js";
import { DEFAULT_PROTECTED_TERMS, findSpans, fromHtml, toHtml } from "./shield.js";
import { cacheKey, createTranslationCache, termsVersion } from "./translation-cache.js";
import { createUsageMeter } from "./usage-meter.js";

const V2_URL = "https://translation.googleapis.com/language/translate/v2";
const v3Url = (projectId) => `https://translation.googleapis.com/v3/projects/${encodeURIComponent(projectId)}/locations/global:translateText`;
// Google allows 128 segments per call and recommends under 30K characters.
const MAX_SEGMENTS = 64;
const MAX_BATCH_CHARS = 24000;

const QUOTA_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded", "quotaExceeded", "RATE_LIMIT_EXCEEDED", "RESOURCE_EXHAUSTED"]);

class ServiceError extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
}

/**
 * One of `auth`, `quota`, `adc-expired`, `unknown` for an HTTP status and Google's error body.
 * On v3 a 401 means the ADC token was refused (expired or revoked), not a bad project.
 */
function errorKind(status, body, provider) {
  const error = body?.error ?? {};
  const reasons = [error.status, ...(error.errors ?? []).map((e) => e?.reason), ...(error.details ?? []).map((d) => d?.reason)];
  if (status === 429 || reasons.some((r) => QUOTA_REASONS.has(r))) return "quota";
  if (status === 401 && provider === "v3") return "adc-expired";
  if (status === 401 || status === 403) return "auth";
  if (status === 400 && /api key/i.test(String(error.message ?? ""))) return "auth";
  return "unknown";
}

/** True when `creds` can translate: a v2 API key, or a v3 Project ID. */
export function credentialsReady(creds) {
  if (creds?.provider === "v3") return typeof creds.projectId === "string" && creds.projectId.trim() !== "";
  return typeof creds?.apiKey === "string" && creds.apiKey.trim() !== "";
}

/** What a `timeout` resolves with when its view closed before the request answered. */
export const ABANDONED = "abandoned";

/**
 * A `timeout` for `translate` from `sleep(ms)` (a view context's sleep). A sleep that really ran
 * `ms` is a timeout (`offline`). One that ends early or rejects means its view closed (every Loupe
 * move is close + reopen) and the request will not come back to it: that is `abandoned`, which the
 * caller sends again from the new view rather than calling the network down.
 */
export function requestTimeout(sleep, ms, now = () => Date.now()) {
  return async () => {
    const start = now();
    try {
      await sleep(ms);
    } catch {
      return ABANDONED;
    }
    return now() - start >= ms * 0.9 ? undefined : ABANDONED;
  };
}

/** Splits `items` into batches inside Google's per-call limits. */
function batches(items, size) {
  const out = [];
  let current = [];
  let chars = 0;
  for (const item of items) {
    const length = size(item);
    if (current.length && (current.length >= MAX_SEGMENTS || chars + length > MAX_BATCH_CHARS)) {
      out.push(current);
      current = [];
      chars = 0;
    }
    current.push(item);
    chars += length;
  }
  if (current.length) out.push(current);
  return out;
}

/**
 * `createTranslationService({ fetch, credentials, protectedTerms?, cache?, timeout? })`
 * - `fetch(url, options)`: the platform fetch.
 * - `credentials()`: `{ provider: "v2", apiKey }`, `{ provider: "v3", projectId }`, or null.
 * - `adc`: the gcloud ADC token source v3 needs (`createAdcToken`).
 * - `protectedTerms()`: the current Protected Terms (default: the seeded list).
 * - `cache`: a translation cache (`get`, `set`); results are stored under `cacheKey`.
 * - `meter`: the monthly usage meter; every character a successful call sent is billed
 *   (shield markup included), cache hits are not.
 * - `timeout()`: a promise that settles when a call has waited too long (fetch has no abort,
 *   so the late response is simply ignored).
 * Failures are reported, never retried: the next attempt is the caller's decision.
 */
export function createTranslationService({
  fetch,
  credentials,
  adc = null,
  protectedTerms = () => DEFAULT_PROTECTED_TERMS,
  cache = createTranslationCache(),
  timeout = null,
  meter = createUsageMeter(),
}) {
  /** The request for one batch: v2 with the API key, or v3 with a fresh ADC token. */
  async function request(creds, q, targetLang, source) {
    if (creds.provider === "v3") {
      let token;
      try {
        token = await adc.token();
      } catch {
        throw new ServiceError("adc-expired");
      }
      const body = { contents: q, targetLanguageCode: targetLang, mimeType: "text/html" };
      if (source) body.sourceLanguageCode = source;
      return {
        url: v3Url(creds.projectId),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "x-goog-user-project": creds.projectId },
        body,
        pick: (json) => json?.translations,
      };
    }
    const body = { q, target: targetLang, format: "html" };
    if (source) body.source = source;
    return {
      url: V2_URL,
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": creds.apiKey },
      body,
      pick: (json) => json?.data?.translations,
    };
  }

  async function post(creds, q, targetLang, source, late) {
    const call = (async () => {
      const { url, headers, body, pick } = await request(creds, q, targetLang, source);
      let response;
      try {
        response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
      } catch {
        throw new ServiceError("offline");
      }
      let json = null;
      try {
        json = await response.json();
      } catch {}
      if (!response.ok) {
        const kind = errorKind(response.status, json, creds.provider);
        if (kind === "adc-expired") adc?.invalidate();
        throw new ServiceError(kind);
      }
      const translations = pick(json);
      if (!Array.isArray(translations) || translations.length !== q.length) throw new ServiceError("unknown");
      return translations.map((t) => String(t?.translatedText ?? ""));
    })();
    if (typeof late !== "function") return call;
    const expired = Promise.resolve(late()).then((why) => {
      throw new ServiceError(why === ABANDONED ? ABANDONED : "offline");
    });
    return Promise.race([call, expired]);
  }

  /**
   * `requests`: `[{ text, direction: "read" | "send", targetLang, sourceLang? }]`. Read requests
   * never name a source, so Google detects it. One result per request, in order:
   * `{ ok: true, text, cached }` or `{ ok: false, error }`. `options.timeout` overrides the
   * service's timeout for this call.
   */
  async function translate(requests, options = {}) {
    const late = options?.timeout ?? timeout;
    const list = Array.isArray(requests) ? requests : [];
    const results = new Array(list.length);
    const terms = protectedTerms();
    const version = termsVersion(terms);
    const keys = list.map((request) => cacheKey(request, version));
    const groups = new Map();
    list.forEach((request, index) => {
      const hit = cache.get(keys[index]);
      if (hit !== undefined) {
        results[index] = { ok: true, text: hit, cached: true };
        return;
      }
      const source = request.direction === "send" ? request.sourceLang ?? "" : "";
      const groupKey = `${request.targetLang}\u0001${source}`;
      const group = groups.get(groupKey) ?? { targetLang: request.targetLang, source, indexes: [] };
      group.indexes.push(index);
      groups.set(groupKey, group);
    });
    if (!groups.size) return results;
    const creds = credentials();
    let failure = null;
    const ready = credentialsReady(creds) && (creds.provider !== "v3" || adc);
    for (const { targetLang, source, indexes } of groups.values()) {
      const shielded = indexes.map((index) => {
        // Line Structure: list markers and indentation are kept back and put back on return.
        const { body, prefixes } = bodiesOf(list[index].text);
        const spans = findSpans(body, terms);
        return { index, spans, prefixes, html: toHtml(body, spans) };
      });
      for (const batch of batches(shielded, (item) => item.html.length)) {
        try {
          // The first failure answers the rest of this call too: nothing is retried or re-sent.
          if (failure) throw new ServiceError(failure);
          if (!ready) throw new ServiceError("auth");
          const texts = await post(creds, batch.map((item) => item.html), targetLang, source, late);
          meter.record(batch.reduce((sum, item) => sum + item.html.length, 0));
          batch.forEach((item, n) => {
            const text = withPrefixes(fromHtml(texts[n], item.spans, item.html), item.prefixes);
            cache.set(keys[item.index], text);
            results[item.index] = { ok: true, text, cached: false };
          });
        } catch (error) {
          const kind = error instanceof ServiceError ? error.kind : "unknown";
          failure = kind;
          batch.forEach((item) => {
            results[item.index] = { ok: false, error: kind };
          });
        }
      }
    }
    return results;
  }

  /** This month's billed characters and the Soft Cap flag: `{ month, billed, softCap, overCap }`. */
  function usage() {
    return meter.read();
  }

  return { translate, usage };
}
