// Translation Runtime: owns Translate's stateful translation lifecycle behind an injected host
// seam (store, fetch, exec, spawn, now, layoutName). GPUI-free, with zero herdr/gpui imports.

import { createAdcToken } from "./adc-token.js";
import { importEnvApiKey } from "./env-import.js";
import { DEFAULT_SETTINGS } from "./settings.js";
import { createTranslationCache } from "./translation-cache.js";
import { ABANDONED, createTranslationService, credentialsReady, requestTimeout } from "./translation-service.js";
import { createUsageMeter } from "./usage-meter.js";

const STORE_LOAD_RETRY_MS = 3000;
const MAX_PER_DISPATCH = 24;
const MAX_MANUAL_REQUESTS = 512;
const REQUEST_TIMEOUT_MS = 12000;
const INFLIGHT_TTL_MS = 2 * REQUEST_TIMEOUT_MS + 6000;
const CACHE_SAVE_MS = 3000;
const OPENER_HOLD_MS = 1000;

/**
 * `createTranslationRuntime({ store, fetch, exec, spawn, now?, layoutName?, ... })`
 * - `store`: LocalStore instance or `() => LocalStore` factory (resolved lazily on first use).
 * - `fetch`, `exec`, `spawn`: injected host ports.
 * - `now`: returns epoch milliseconds (drives all clocks, retries, TTLs, and usage months).
 * - `layoutName`: returns the active Herdr layout name (defaults to "main").
 */
export function createTranslationRuntime({
  store,
  fetch,
  exec,
  spawn = null,
  now = () => Date.now(),
  layoutName = () => "main",
  storeLoadRetryMs = STORE_LOAD_RETRY_MS,
  maxPerDispatch = MAX_PER_DISPATCH,
  requestTimeoutMs = REQUEST_TIMEOUT_MS,
  inflightTtlMs = INFLIGHT_TTL_MS,
  cacheSaveMs = CACHE_SAVE_MS,
  openerHoldMs = OPENER_HOLD_MS,
}) {
  let resolvedStore = typeof store === "function" ? null : store;
  const storeOf = () => {
    if (!resolvedStore) resolvedStore = store();
    return resolvedStore;
  };

  let settings = DEFAULT_SETTINGS;
  let settingsHydrated = false;
  const earlySettingEdits = [];
  let settingsSaveChain = Promise.resolve();
  const softCap = () => settings.softCap;
  const dateNow = () => new Date(now());

  const cache = createTranslationCache();
  let credentials = null;
  let credentialsEdited = false;
  let adc = null;
  let service = null;
  let meter = createUsageMeter({ now: dateNow, softCap });
  let error = null;
  let generation = 0;
  let revision = 0;
  let savedCacheRevision = 0;
  let cacheSaveAt = 0;
  let savingCache = false;
  let cacheFlushPending = false;
  let savedUsageRevision = 0;
  let savingUsage = false;
  const unfolded = new Set();

  // In-flight request tracking: deduplicates sent keys across polls,
  // frees keys immediately when their owning Loupe closes, and expires stalled tasks after TTL.
  const inflightByKey = new Map();
  const inflightRequests = new Map();
  let inflightTokens = 0;

  // Opener-close hold: blocks dispatch while a copy that opened
  // the Loupe is still closing, since Herdr drops fetches tied to a closing opener.
  const closingOpeners = new Map();

  // Manual-only dispatch queue: keys the user explicitly asked
  // to translate. Only the keys actually included in the bounded batch are consumed on dispatch,
  // so requests past `maxPerDispatch` stay queued for subsequent batches.
  const manualRequested = new Set();

  function queueManualKeys(keys) {
    for (const key of keys ?? []) {
      if (typeof key !== "string") continue;
      manualRequested.delete(key);
      manualRequested.add(key);
    }
    while (manualRequested.size > MAX_MANUAL_REQUESTS) {
      manualRequested.delete(manualRequested.values().next().value);
    }
  }

  function holdOpener(id) {
    if (id != null) closingOpeners.set(id, now());
  }

  function releaseOpener(id) {
    closingOpeners.delete(id);
  }

  function openerBusy() {
    const at = now();
    for (const [id, since] of closingOpeners) {
      if (at - since < openerHoldMs) return true;
      closingOpeners.delete(id);
    }
    return false;
  }

  function adcOf() {
    if (!adc) adc = createAdcToken({ exec, now });
    return adc;
  }

  function serviceOf() {
    if (!service) {
      service = createTranslationService({
        fetch,
        credentials: () => credentials,
        adc: adcOf(),
        protectedTerms: () => settings.protectedTerms,
        cache,
        meter,
      });
    }
    return service;
  }

  function freeInflight(token) {
    const req = inflightRequests.get(token);
    if (!req) return;
    for (const key of req.keys) if (inflightByKey.get(key) === req) inflightByKey.delete(key);
  }

  function pruneInflight(at) {
    for (const [token, req] of inflightRequests) {
      if (at < req.until) continue;
      freeInflight(token);
      inflightRequests.delete(token);
    }
  }

  function inflightHas(key) {
    const req = inflightByKey.get(key);
    if (!req) return false;
    if (now() < req.until) return true;
    inflightByKey.delete(key);
    return false;
  }

  function inflightAdd(keys, owner = null, { manual = false } = {}) {
    const at = now();
    pruneInflight(at);
    inflightTokens += 1;
    const req = { keys: [...keys], owner, until: at + inflightTtlMs, abandoned: false, manual };
    inflightRequests.set(inflightTokens, req);
    for (const key of req.keys) inflightByKey.set(key, req);
    return inflightTokens;
  }

  function inflightSettle(token) {
    const req = inflightRequests.get(token);
    if (!req) return false;
    freeInflight(token);
    inflightRequests.delete(token);
    return !req.abandoned;
  }

  function abandonRequests(owner) {
    if (owner == null) return;
    for (const [token, req] of inflightRequests) {
      if (req.owner !== owner || req.abandoned) continue;
      freeInflight(token);
      req.abandoned = true;
      if (req.manual) queueManualKeys(req.keys);
    }
  }

  const timeoutOf = (sleep) => (typeof sleep === "function" ? requestTimeout(sleep, requestTimeoutMs, now) : null);

  function runSpawned(task, cx) {
    if (typeof spawn === "function") {
      spawn(task, cx);
      return;
    }
    if (typeof cx?.spawn === "function") {
      cx.spawn(async (acx) => task((ms) => acx.sleep(ms)));
      return;
    }
    task(null);
  }

  // Startup hydration state: a host read lost when the view that
  // started it closes never settles, so any read older than `storeLoadRetryMs` is retried.
  let loaded = false;
  let loadAttempt = 0;
  let loadStartedAt = 0;
  let loadRunning = false;
  let wakeLoaded = null;
  const ready = new Promise((resolve) => {
    wakeLoaded = resolve;
  });

  function bump() {
    revision += 1;
  }

  function persistSettings(next) {
    settingsSaveChain = settingsSaveChain.then(() => storeOf().saveSettings(next)).catch(() => {});
  }

  function hydrateSettings(stored) {
    let next = stored;
    for (const edit of earlySettingEdits.splice(0)) next = edit(next) || next;
    settingsHydrated = true;
    settings = next;
    if (next !== stored) persistSettings(next);
  }

  function currentSettings() {
    return settings;
  }

  function updateSettings(edit) {
    const next = edit(settings);
    if (!next || next === settings) return settings;
    settings = next;
    if (settingsHydrated) persistSettings(next);
    else earlySettingEdits.push(edit);
    bump();
    return next;
  }

  function finishLoad() {
    loaded = true;
    loadRunning = false;
    wakeLoaded();
  }

  function ensureLoaded() {
    if (loaded || (loadRunning && now() - loadStartedAt < storeLoadRetryMs)) return;
    const mine = ++loadAttempt;
    loadRunning = true;
    loadStartedAt = now();
    let reading;
    try {
      const s = storeOf();
      reading = Promise.all([
        s.loadCredentials().catch(() => null),
        s.loadCache().catch(() => []),
        s.loadSettings().catch(() => DEFAULT_SETTINGS),
        s.loadUsage().catch(() => null),
      ]);
    } catch (err) {
      reading = Promise.reject(err);
    }
    reading.then(
      ([loadedCreds, entries, loadedSettings, usage]) => {
        if (mine !== loadAttempt || loaded) return;
        try {
          hydrateSettings(loadedSettings);
          if (!credentialsEdited) credentials = loadedCreds;
          meter = createUsageMeter({ now: dateNow, softCap, state: usage });
          savedUsageRevision = meter.revision;
          service = null;
          for (const [key, text] of entries ?? []) {
            if (cache.peek(key) === undefined) cache.set(key, text);
          }
          savedCacheRevision = cache.revision;
          bump();
        } finally {
          finishLoad();
        }
      },
      () => {
        if (mine === loadAttempt && !loaded) {
          hydrateSettings(DEFAULT_SETTINGS);
          finishLoad();
        }
      },
    );
  }

  function whenLoaded() {
    ensureLoaded();
    return ready;
  }

  function translationView() {
    return {
      loaded,
      hasCredentials: credentialsReady(credentials),
      provider: credentials?.provider ?? "v2",
      hasApiKey: Boolean(credentials?.apiKey),
      projectId: credentials?.projectId ?? "",
      error,
      revision,
      translations: cache,
      languages: settings.languages,
      protectedTerms: settings.protectedTerms,
      unfolded,
      manualOnly: settings.manualOnly,
      usage: meter.read(),
    };
  }

  function activeLayoutName() {
    try {
      const name = layoutName?.();
      if (typeof name === "string" && name) return name;
    } catch {}
    return "main";
  }

  function dispatch(work, cx = null, owner = null) {
    if (!loaded || !credentialsReady(credentials) || error || openerBusy()) return;
    const manualOnly = settings.manualOnly;
    const waiting = (Array.isArray(work) ? work : []).filter((item) => !inflightHas(item.key));
    const eligible = manualOnly ? waiting.filter((item) => manualRequested.has(item.key)) : waiting;
    const batch = eligible.slice(0, maxPerDispatch);
    if (!batch.length) return;
    const runGeneration = generation;
    const keys = batch.map((item) => item.key);
    for (const key of keys) manualRequested.delete(key);
    const token = inflightAdd(keys, owner, { manual: manualOnly });
    runSpawned(async (sleep) => {
      try {
        const requests = batch.map(({ text, direction, targetLang }) => ({ text, direction, targetLang }));
        const results = await serviceOf().translate(requests, { timeout: timeoutOf(sleep) });
        if (!inflightSettle(token) || runGeneration !== generation) return;
        if (manualOnly) {
          const abandonedKeys = batch
            .filter((_item, idx) => results[idx]?.error === ABANDONED)
            .map((item) => item.key);
          if (abandonedKeys.length) queueManualKeys(abandonedKeys);
        }
        const failed = results.find((result) => !result?.ok && result?.error !== ABANDONED);
        if (failed) error = failed.error ?? "unknown";
      } catch {
        if (inflightSettle(token) && runGeneration === generation) error = "unknown";
      } finally {
        inflightSettle(token);
        bump();
      }
    }, cx);
  }

  function isSending(key) {
    return Boolean(key) && inflightHas(key);
  }

  function requestTranslation(keys) {
    queueManualKeys(keys);
    bump();
  }

  function unfold(key, pieceKeys = []) {
    if (typeof key !== "string") return;
    unfolded.add(key);
    queueManualKeys(pieceKeys);
    bump();
  }

  function cachedCount() {
    return cache.size;
  }

  function cachedBytes() {
    return cache.bytes;
  }

  function markShown(keys) {
    cache.touch(keys);
  }

  function maybeSaveUsage() {
    const rev = meter.revision;
    if (savingUsage || rev === savedUsageRevision) return;
    savingUsage = true;
    storeOf()
      .saveUsage(meter.toJSON())
      .then(() => {
        savedUsageRevision = rev;
      })
      .catch(() => {})
      .finally(() => {
        savingUsage = false;
      });
  }

  function maybeSaveCache(at = now()) {
    maybeSaveUsage();
    if (savingCache || cache.revision === savedCacheRevision) return;
    if (!cacheFlushPending && at - cacheSaveAt < cacheSaveMs) return;
    const rev = cache.revision;
    savingCache = true;
    cacheFlushPending = false;
    cacheSaveAt = at;
    storeOf()
      .saveCache(cache.toJSON())
      .then(() => {
        savedCacheRevision = rev;
      })
      .catch(() => {})
      .finally(() => {
        savingCache = false;
        if (cacheFlushPending && cache.revision !== savedCacheRevision) maybeSaveCache(now());
      });
  }

  function clearCache() {
    cache.clear();
    cacheSaveAt = 0;
    cacheFlushPending = true;
    maybeSaveCache(now());
    bump();
  }

  function retry() {
    error = null;
    generation += 1;
    bump();
  }

  async function applyCredentials(patch) {
    const s = storeOf();
    await s.saveCredentials(patch);
    credentials = await s.loadCredentials();
    credentialsEdited = true;
    error = null;
    generation += 1;
    bump();
  }

  function saveApiKey(apiKey) {
    return applyCredentials({ provider: "v2", apiKey: String(apiKey ?? "").trim() });
  }

  function selectProvider(provider) {
    return applyCredentials({ provider });
  }

  function saveProjectId(projectId) {
    return applyCredentials({ provider: "v3", projectId });
  }

  async function testAdc() {
    const result = await adcOf().test();
    if (result.ok && error) retry();
    return result;
  }

  async function importKeyFromShell() {
    const found = await importEnvApiKey({ exec });
    if (!found.ok) return found;
    await saveApiKey(found.apiKey);
    return { ok: true };
  }

  async function translateReply(request, sleep) {
    await whenLoaded();
    if (!credentialsReady(credentials)) return { ok: false, error: "setup" };
    try {
      const [result] = await serviceOf().translate([request], { timeout: timeoutOf(sleep) });
      if (result?.error === ABANDONED) return { ok: false, error: "offline" };
      return result ?? { ok: false, error: "unknown" };
    } catch {
      return { ok: false, error: "unknown" };
    } finally {
      bump();
    }
  }

  return {
    ensureLoaded,
    whenLoaded,
    translationView,
    currentSettings,
    updateSettings,
    activeLayoutName,
    cachedCount,
    cachedBytes,
    dispatch,
    isSending,
    holdOpener,
    releaseOpener,
    abandonRequests,
    markShown,
    maybeSaveCache,
    requestTranslation,
    unfold,
    clearCache,
    retry,
    saveApiKey,
    selectProvider,
    saveProjectId,
    testAdc,
    importKeyFromShell,
    translateReply,
  };
}
