import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTranslationRuntime } from "../mods/translate/core/translation-runtime.js";
import { createLocalStore } from "../mods/translate/core/local-store.js";
import { DEFAULT_SETTINGS, addProtectedTerm, withManualOnly } from "../mods/translate/core/settings.js";
import { cacheKey, termsVersion } from "../mods/translate/core/translation-cache.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function workItem(text, targetLang = "zh-CN", terms = DEFAULT_SETTINGS.protectedTerms) {
  const req = { text, direction: "read", targetLang };
  return { key: cacheKey(req, termsVersion(terms)), ...req };
}

function makeRig({
  initialCredentials = { provider: "v2", apiKey: "k-test" },
  initialCache = [],
  initialSettings = DEFAULT_SETTINGS,
  initialUsage = null,
  layoutName = () => "main",
  storeOverrides = {},
  fetchImpl = null,
  execImpl = null,
  spawnImpl = null,
} = {}) {
  const clock = { now: Date.parse("2026-12-14T10:00:00Z") };
  const loads = { credentials: 0, cache: 0, settings: 0, usage: 0 };
  const saves = { credentials: [], cache: [], settings: [], usage: [] };
  let storedCredentials = initialCredentials;
  let storedCache = initialCache;
  let storedSettings = initialSettings;
  let storedUsage = initialUsage;

  const store = {
    async loadCredentials() {
      loads.credentials += 1;
      return storedCredentials;
    },
    async saveCredentials(patch) {
      saves.credentials.push(patch);
      storedCredentials = { ...(storedCredentials ?? {}), ...patch };
    },
    async loadCache() {
      loads.cache += 1;
      return storedCache;
    },
    async saveCache(entries) {
      saves.cache.push(entries);
      storedCache = entries;
    },
    async loadSettings() {
      loads.settings += 1;
      return storedSettings;
    },
    async saveSettings(settings) {
      saves.settings.push(settings);
      storedSettings = settings;
    },
    async loadUsage() {
      loads.usage += 1;
      return storedUsage;
    },
    async saveUsage(usage) {
      saves.usage.push(usage);
      storedUsage = usage;
    },
    ...storeOverrides,
  };

  const fetchCalls = [];
  const fetch = fetchImpl ?? (async (url, options) => {
    const body = JSON.parse(options.body);
    fetchCalls.push({ url, headers: options.headers, body });
    const list = body.q ?? body.contents ?? [];
    const translations = list.map((q) => ({ translatedText: `译:${q}` }));
    const json = body.contents ? { translations } : { data: { translations } };
    return { status: 200, ok: true, json: async () => json };
  });

  const execCalls = [];
  const exec = execImpl ?? (async (command, args, options) => {
    execCalls.push({ command, args, options });
    return { code: 0, stdout: "tok-123\n", stderr: "" };
  });

  const runtime = createTranslationRuntime({
    store,
    fetch,
    exec,
    spawn: spawnImpl ?? ((task) => {
      task(null);
    }),
    now: () => clock.now,
    layoutName,
  });

  return { runtime, clock, store, loads, saves, fetchCalls, execCalls };
}

describe("Translation Runtime: startup hydration and retry", () => {
  it("starts one read while young and populates credentials, cache, settings, and usage once answered", async () => {
    const gate = deferred();
    const { runtime, clock, loads } = makeRig({
      initialCredentials: { provider: "v2", apiKey: "abc" },
      initialCache: [["k1", "你好"]],
      initialUsage: { month: "2026-12", billed: 420 },
      storeOverrides: {
        loadCache: async () => {
          loads.cache += 1;
          return gate.promise;
        },
      },
    });
    assert.equal(runtime.translationView().loaded, false);
    runtime.ensureLoaded();
    clock.now += 2999;
    runtime.ensureLoaded();
    assert.equal(loads.cache, 1);
    assert.equal(runtime.translationView().loaded, false);

    gate.resolve([["k1", "你好"]]);
    await settle();

    const tv = runtime.translationView();
    assert.equal(tv.loaded, true);
    assert.equal(tv.hasCredentials, true);
    assert.equal(tv.hasApiKey, true);
    assert.equal(tv.translations.peek("k1"), "你好");
    assert.equal(tv.usage.billed, 420);
  });

  it("retries a stalled startup read after retryMs, ignores the stale attempt, and wakes earlier waiters", async () => {
    const attempts = [];
    const { runtime, clock } = makeRig({
      storeOverrides: {
        loadCredentials: () => {
          const d = deferred();
          attempts.push(d);
          return d.promise;
        },
      },
    });
    let woke = false;
    runtime.whenLoaded().then(() => {
      woke = true;
    });
    assert.equal(attempts.length, 1);

    clock.now += 3000;
    runtime.ensureLoaded();
    assert.equal(attempts.length, 2);

    // Stale first attempt settles after retry started: must be ignored.
    attempts[0].resolve({ provider: "v2", apiKey: "stale" });
    await settle();
    assert.equal(runtime.translationView().loaded, false);
    assert.equal(woke, false);

    // Second attempt settles: applied and wakes earlier waiter.
    attempts[1].resolve({ provider: "v2", apiKey: "fresh" });
    await settle();
    assert.equal(runtime.translationView().loaded, true);
    assert.equal(runtime.translationView().hasApiKey, true);
    assert.equal(woke, true);
  });

  it("counts a failed startup read as loaded with nothing applied so setup can prompt", async () => {
    const { runtime } = makeRig({
      storeOverrides: {
        loadCredentials: async () => {
          throw new Error("unreadable");
        },
      },
    });
    await runtime.whenLoaded();
    assert.equal(runtime.translationView().loaded, true);
    assert.equal(runtime.translationView().hasCredentials, false);
  });

  it("resolves activeLayoutName from the injected port and falls back to main", () => {
    let current = "coding";
    const { runtime } = makeRig({ layoutName: () => current });
    assert.equal(runtime.activeLayoutName(), "coding");
    current = "";
    assert.equal(runtime.activeLayoutName(), "main");
  });
});

describe("Translation Runtime: settings hydration and ordered persistence", () => {
  it("applies early edits in memory without saving, then replays them onto loaded settings and saves once", async () => {
    const loadGate = deferred();
    const stored = addProtectedTerm(DEFAULT_SETTINGS, "Loupe");
    const { runtime, saves } = makeRig({
      storeOverrides: { loadSettings: () => loadGate.promise },
    });

    const beforeRev = runtime.translationView().revision;
    runtime.updateSettings((s) => withManualOnly(s, true));
    await settle();
    assert.equal(runtime.currentSettings().manualOnly, true);
    assert.equal(runtime.translationView().revision, beforeRev + 1);
    assert.deepEqual(saves.settings, []);

    runtime.ensureLoaded();
    loadGate.resolve(stored);
    await runtime.whenLoaded();
    await settle();

    assert.equal(runtime.currentSettings().manualOnly, true);
    assert.ok(runtime.currentSettings().protectedTerms.includes("Loupe"));
    assert.equal(saves.settings.length, 1);
    assert.equal(saves.settings[0], runtime.currentSettings());
  });

  it("does not write settings.json on hydration when nothing was edited early", async () => {
    const stored = addProtectedTerm(DEFAULT_SETTINGS, "Loupe");
    const { runtime, saves } = makeRig({ initialSettings: stored });
    await runtime.whenLoaded();
    await settle();
    assert.equal(runtime.currentSettings(), stored);
    assert.deepEqual(saves.settings, []);
  });

  it("serializes post-hydration settings saves so the last edit lands last on disk", async () => {
    const firstWrite = deferred();
    const written = [];
    const { runtime } = makeRig({
      storeOverrides: {
        saveSettings: async (s) => {
          if (written.length === 0) await firstWrite.promise;
          written.push(s.manualOnly);
        },
      },
    });
    await runtime.whenLoaded();

    runtime.updateSettings((s) => withManualOnly(s, true));
    runtime.updateSettings((s) => withManualOnly(s, false));
    await settle();
    assert.deepEqual(written, []);

    firstWrite.resolve();
    await settle();
    await settle();
    assert.deepEqual(written, [true, false]);
  });

  it("still hydrates and persists early and later settings edits when loadCredentials or loadCache rejects", async () => {
    for (const failingPort of ["loadCredentials", "loadCache"]) {
      const stored = addProtectedTerm(DEFAULT_SETTINGS, "Loupe");
      const { runtime, saves } = makeRig({
        initialSettings: stored,
        storeOverrides: {
          [failingPort]: async () => {
            throw new Error(`${failingPort} failed`);
          },
        },
      });

      runtime.updateSettings((s) => withManualOnly(s, true));
      await runtime.whenLoaded();
      await settle();

      assert.equal(runtime.translationView().loaded, true);
      assert.equal(runtime.currentSettings().manualOnly, true);
      assert.ok(runtime.currentSettings().protectedTerms.includes("Loupe"));
      assert.equal(saves.settings.length, 1, `${failingPort} failure must still replay and save early settings edits`);

      runtime.updateSettings((s) => withManualOnly(s, false));
      await settle();
      assert.equal(saves.settings.length, 2, `${failingPort} failure must not leave settingsHydrated stuck false`);
      assert.equal(saves.settings[1].manualOnly, false);
    }
  });
});

describe("Translation Runtime: credentials, pre-load race, and shell import", () => {
  it("preserves an API key saved before startup disk hydration finishes", async () => {
    const cacheGate = deferred();
    const { runtime } = makeRig({
      initialCredentials: null,
      storeOverrides: { loadCache: () => cacheGate.promise },
    });

    // Startup read begins and reads `null` credentials while cache load is still pending.
    runtime.ensureLoaded();
    await settle();
    assert.equal(runtime.translationView().loaded, false);

    // User saves a key before startup hydration finishes.
    await runtime.saveApiKey("  live-key  ");
    assert.equal(runtime.translationView().hasApiKey, true);
    assert.equal(runtime.translationView().hasCredentials, true);

    // Startup hydration now resolves with stale `null` credentials: must NOT overwrite.
    cacheGate.resolve([]);
    await runtime.whenLoaded();
    assert.equal(runtime.translationView().loaded, true);
    assert.equal(runtime.translationView().hasApiKey, true);
    assert.equal(runtime.translationView().hasCredentials, true);
  });

  it("preserves a v3 Project ID saved before startup disk hydration finishes", async () => {
    const cacheGate = deferred();
    const { runtime } = makeRig({
      initialCredentials: { provider: "v2", apiKey: "old-key" },
      storeOverrides: { loadCache: () => cacheGate.promise },
    });

    runtime.ensureLoaded();
    await settle();

    await runtime.saveProjectId("my-gcp-project");
    assert.equal(runtime.translationView().provider, "v3");
    assert.equal(runtime.translationView().projectId, "my-gcp-project");

    cacheGate.resolve([]);
    await runtime.whenLoaded();
    assert.equal(runtime.translationView().provider, "v3");
    assert.equal(runtime.translationView().projectId, "my-gcp-project");
  });

  it("switches provider while preserving previously saved credentials for the other", async () => {
    const { runtime } = makeRig({
      initialCredentials: { provider: "v2", apiKey: "v2-key", projectId: "my-gcp-project" },
    });
    await runtime.whenLoaded();
    await runtime.selectProvider("v3");
    assert.equal(runtime.translationView().provider, "v3");
    assert.equal(runtime.translationView().projectId, "my-gcp-project");
    assert.equal(runtime.translationView().hasApiKey, true);
  });

  it("imports GOOGLE_TRANSLATE_API_KEY from the shell and saves it, or reports missing/failure", async () => {
    const MARK = "\u001e";
    let stdout = `${MARK}shell-key-99${MARK}`;
    const { runtime, saves } = makeRig({
      initialCredentials: null,
      execImpl: async () => ({ code: 0, stdout, stderr: "" }),
    });
    await runtime.whenLoaded();

    assert.deepEqual(await runtime.importKeyFromShell(), { ok: true });
    assert.equal(runtime.translationView().hasApiKey, true);
    assert.deepEqual(saves.credentials, [{ provider: "v2", apiKey: "shell-key-99" }]);

    stdout = `${MARK}${MARK}`;
    assert.deepEqual(await runtime.importKeyFromShell(), { ok: false, reason: "missing" });
  });
});

describe("Translation Runtime: dispatch, in-flight deduplication, TTL, abandonment, and errors", () => {
  it("gates dispatch on loaded state and credentials, deduplicates in-flight keys, and stores translations", async () => {
    const firstFetch = deferred();
    const { runtime, fetchCalls } = makeRig({
      fetchImpl: async (url, options) => {
        const body = JSON.parse(options.body);
        fetchCalls.push({ url, body });
        return firstFetch.promise;
      },
    });
    const item = workItem("Hello world.");

    // Before loaded: does not send.
    runtime.dispatch([item], null, "loupe-1");
    assert.equal(fetchCalls.length, 0);

    await runtime.whenLoaded();
    runtime.dispatch([item], null, "loupe-1");
    assert.equal(runtime.isSending(item.key), true);
    await settle();
    assert.equal(fetchCalls.length, 1);

    // Duplicate poll while in flight: does not send again.
    runtime.dispatch([item], null, "loupe-1");
    await settle();
    assert.equal(fetchCalls.length, 1);

    firstFetch.resolve({
      status: 200,
      ok: true,
      json: async () => ({ data: { translations: [{ translatedText: "你好世界。" }] } }),
    });
    await settle();
    await settle();

    assert.equal(runtime.isSending(item.key), false);
    assert.equal(runtime.translationView().translations.peek(item.key), "你好世界。");
    assert.equal(runtime.translationView().usage.billed, "Hello world.".length);
  });

  it("expires stalled in-flight keys after TTL and ignores a late settle from the expired request", async () => {
    const fetches = [];
    const { runtime, clock } = makeRig({
      fetchImpl: async (_url, options) => {
        const d = deferred();
        fetches.push({ body: JSON.parse(options.body), d });
        return d.promise;
      },
    });
    await runtime.whenLoaded();
    const item = workItem("Stalled request.");

    runtime.dispatch([item], null, "loupe-1");
    await settle();
    assert.equal(fetches.length, 1);
    clock.now += 29999;
    assert.equal(runtime.isSending(item.key), true);

    // Past 30s TTL: key is sendable again.
    clock.now += 1;
    assert.equal(runtime.isSending(item.key), false);
    runtime.dispatch([item], null, "loupe-2");
    await settle();
    assert.equal(fetches.length, 2);
    assert.equal(runtime.isSending(item.key), true);

    // First expired fetch fails late: must NOT release loupe-2's in-flight key or set an error.
    fetches[0].d.reject(new Error("late network error"));
    await settle();
    await settle();
    assert.equal(runtime.isSending(item.key), true);
    assert.equal(runtime.translationView().error, null);

    // Second fetch succeeds cleanly.
    fetches[1].d.resolve({
      status: 200,
      ok: true,
      json: async () => ({ data: { translations: [{ translatedText: "恢复成功。" }] } }),
    });
    await settle();
    await settle();
    assert.equal(runtime.isSending(item.key), false);
    assert.equal(runtime.translationView().translations.peek(item.key), "恢复成功。");
  });

  it("abandons a closing Loupe's in-flight keys without surfacing a false error while keeping another Loupe's keys held", async () => {
    const fetches = [];
    const { runtime } = makeRig({
      fetchImpl: async (_url, options) => {
        const d = deferred();
        fetches.push({ body: JSON.parse(options.body), d });
        return d.promise;
      },
    });
    await runtime.whenLoaded();

    const a = workItem("Paragraph A.");
    const b = workItem("Paragraph B.");
    const loupe1 = { id: 1 };
    const loupe2 = { id: 2 };

    runtime.dispatch([a], null, loupe1);
    runtime.dispatch([b], null, loupe2);
    assert.equal(runtime.isSending(a.key), true);
    assert.equal(runtime.isSending(b.key), true);
    await settle();

    // loupe1 closes mid-request: its keys free immediately; loupe2 stays held.
    runtime.abandonRequests(loupe1);
    assert.equal(runtime.isSending(a.key), false);
    assert.equal(runtime.isSending(b.key), true);

    // Replacement loupe retries `a` immediately.
    const loupe3 = { id: 3 };
    runtime.dispatch([a], null, loupe3);
    await settle();
    assert.equal(fetches.length, 3);
    assert.equal(runtime.isSending(a.key), true);

    // Abandoned fetch for loupe1 fails (simulating cancelled fetch / timeout): no error, loupe3 stays in flight.
    fetches[0].d.reject(new Error("cancelled"));
    await settle();
    await settle();
    assert.equal(runtime.translationView().error, null);
    assert.equal(runtime.isSending(a.key), true);

    // Repeated abandon of loupe1 must not free loupe3's key.
    runtime.abandonRequests(loupe1);
    assert.equal(runtime.isSending(a.key), true);

    // loupe3 succeeds.
    fetches[2].d.resolve({
      status: 200,
      ok: true,
      json: async () => ({ data: { translations: [{ translatedText: "段落 A。" }] } }),
    });
    await settle();
    await settle();
    assert.equal(runtime.translationView().translations.peek(a.key), "段落 A。");
  });

  it("halts further dispatches on provider error until retry() clears it and ignores stale pre-retry failures", async () => {
    let mode = "fail-403";
    const slowFetch = deferred();
    let calls = 0;
    const { runtime } = makeRig({
      fetchImpl: async () => {
        calls += 1;
        if (mode === "fail-403") return { status: 403, ok: false, json: async () => ({ error: { code: 403 } }) };
        if (mode === "slow") return slowFetch.promise;
        return { status: 200, ok: true, json: async () => ({ data: { translations: [{ translatedText: "成功。" }] } }) };
      },
    });
    await runtime.whenLoaded();

    const item = workItem("Check error handling.");
    runtime.dispatch([item], null, "loupe-1");
    await settle();
    await settle();
    assert.equal(runtime.translationView().error, "auth");

    // While error is active, dispatch does nothing.
    runtime.dispatch([item], null, "loupe-1");
    await settle();
    assert.equal(calls, 1);

    // retry() clears error and bumps generation so dispatch resumes.
    mode = "slow";
    runtime.retry();
    assert.equal(runtime.translationView().error, null);
    runtime.dispatch([item], null, "loupe-1");
    await settle();
    assert.equal(calls, 2);

    // Another retry() bumps generation while slowFetch is still in flight; its failure must be ignored.
    runtime.retry();
    slowFetch.resolve({ status: 429, ok: false, json: async () => ({ error: { code: 429 } }) });
    await settle();
    await settle();
    assert.equal(runtime.translationView().error, null);
  });
});

describe("Translation Runtime: opener-close hold", () => {
  it("blocks replacement Loupe dispatch until every held opener closes, then dispatches cleanly", async () => {
    const { runtime, fetchCalls } = makeRig();
    await runtime.whenLoaded();
    const item = workItem("Wait for opener.");

    runtime.holdOpener("launcher-1");
    runtime.holdOpener("gesture-1");
    runtime.dispatch([item], null, "loupe-2");
    await settle();
    assert.equal(fetchCalls.length, 0);

    // Still held while one opener remains open.
    runtime.releaseOpener("launcher-1");
    runtime.dispatch([item], null, "loupe-2");
    await settle();
    assert.equal(fetchCalls.length, 0);

    // Once all openers release, next poll dispatches cleanly.
    runtime.releaseOpener("gesture-1");
    runtime.dispatch([item], null, "loupe-2");
    await settle();
    await settle();
    assert.equal(fetchCalls.length, 1);
    assert.equal(runtime.translationView().translations.peek(item.key), "译:Wait for opener.");
  });

  it("releases a stale opener hold after openerHoldMs if close never arrives, and ignores null/unknown ids", async () => {
    const { runtime, clock, fetchCalls } = makeRig();
    await runtime.whenLoaded();
    const item = workItem("Never closed.");

    runtime.holdOpener(null);
    runtime.releaseOpener("unknown");
    runtime.releaseOpener(null);
    runtime.holdOpener("stuck-opener");

    clock.now += 999;
    runtime.dispatch([item], null, "loupe-2");
    await settle();
    assert.equal(fetchCalls.length, 0);

    clock.now += 1;
    runtime.dispatch([item], null, "loupe-2");
    await settle();
    await settle();
    assert.equal(fetchCalls.length, 1);
  });
});

describe("Translation Runtime: manual-only mode, >24 batch queuing, and Cost Breaker unfold", () => {
  it("sends nothing automatically in manual-only mode, sends requested keys once, and keeps un-arrived keys until they appear", async () => {
    const { runtime, fetchCalls } = makeRig({
      initialSettings: withManualOnly(DEFAULT_SETTINGS, true),
    });
    await runtime.whenLoaded();

    const a = workItem("First paragraph.");
    const b = workItem("Second paragraph.");
    const c = workItem("Third paragraph.");

    runtime.dispatch([a, b], null, "loupe-1");
    await settle();
    assert.equal(fetchCalls.length, 0);

    // Request `b` (present) and `c` (not yet in work).
    runtime.requestTranslation([b.key, c.key]);
    runtime.dispatch([a, b], null, "loupe-1");
    await settle();
    await settle();
    assert.equal(fetchCalls.length, 1);
    assert.deepEqual(fetchCalls[0].body.q, ["Second paragraph."]);
    assert.equal(runtime.translationView().translations.peek(b.key), "译:Second paragraph.");
    assert.equal(runtime.translationView().translations.peek(a.key), undefined);

    // Next poll with same work sends nothing (`b` was consumed, `a` was not requested).
    runtime.dispatch([a, b], null, "loupe-1");
    await settle();
    assert.equal(fetchCalls.length, 1);

    // When `c` later appears in work, its queued request is sent once.
    runtime.dispatch([a, c], null, "loupe-1");
    await settle();
    await settle();
    assert.equal(fetchCalls.length, 2);
    assert.deepEqual(fetchCalls[1].body.q, ["Third paragraph."]);
    assert.equal(runtime.translationView().translations.peek(c.key), "译:Third paragraph.");
  });

  it("delivers every requested slot across consecutive batches when more than 24 slots are requested in manual-only mode", async () => {
    const { runtime, fetchCalls } = makeRig({
      initialSettings: withManualOnly(DEFAULT_SETTINGS, true),
    });
    await runtime.whenLoaded();

    const items = Array.from({ length: 55 }, (_, i) => workItem(`Manual slot number ${i + 1}.`));
    runtime.requestTranslation(items.map((item) => item.key));

    // Poll 1: dispatches first 24 items, leaves items 25..55 queued.
    runtime.dispatch(items, null, "loupe-1");
    await settle();
    await settle();
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].body.q.length, 24);

    // Poll 2: dispatches next 24 items (25..48), leaves items 49..55 queued.
    const remainingAfter1 = items.filter((item) => runtime.translationView().translations.peek(item.key) === undefined);
    assert.equal(remainingAfter1.length, 31);
    runtime.dispatch(remainingAfter1, null, "loupe-1");
    await settle();
    await settle();
    assert.equal(fetchCalls.length, 2);
    assert.equal(fetchCalls[1].body.q.length, 24);

    // Poll 3: dispatches final 7 items (49..55).
    const remainingAfter2 = items.filter((item) => runtime.translationView().translations.peek(item.key) === undefined);
    assert.equal(remainingAfter2.length, 7);
    runtime.dispatch(remainingAfter2, null, "loupe-1");
    await settle();
    await settle();
    assert.equal(fetchCalls.length, 3);
    assert.equal(fetchCalls[2].body.q.length, 7);

    // Every single one of the 55 requested slots is now translated and cached.
    for (const item of items) {
      assert.equal(runtime.translationView().translations.peek(item.key), `译:${item.text}`);
    }

    // Subsequent poll sends nothing.
    runtime.dispatch(items, null, "loupe-1");
    await settle();
    assert.equal(fetchCalls.length, 3);
  });

  it("unfold marks a Cost Breaker slot unfolded and dispatches its remaining pieces in manual-only mode", async () => {
    const { runtime, fetchCalls } = makeRig({
      initialSettings: withManualOnly(DEFAULT_SETTINGS, true),
    });
    await runtime.whenLoaded();

    const head = workItem("Head piece.");
    const middle = workItem("Middle piece.");
    const tail = workItem("Tail piece.");

    runtime.unfold("slot-key-1", [head.key, middle.key, tail.key]);
    assert.equal(runtime.translationView().unfolded.has("slot-key-1"), true);

    runtime.dispatch([head, middle, tail], null, "loupe-1");
    await settle();
    await settle();
    assert.equal(fetchCalls.length, 1);
    assert.deepEqual(fetchCalls[0].body.q, ["Head piece.", "Middle piece.", "Tail piece."]);
  });

  it("re-queues abandoned manual-only keys when a Loupe closes mid-request so the replacement Loupe retries", async () => {
    const fetches = [];
    const { runtime } = makeRig({
      initialSettings: withManualOnly(DEFAULT_SETTINGS, true),
      fetchImpl: async (_url, options) => {
        const d = deferred();
        fetches.push({ body: JSON.parse(options.body), d });
        return d.promise;
      },
    });
    await runtime.whenLoaded();

    const item = workItem("Manual retry after close.");
    runtime.requestTranslation([item.key]);
    runtime.dispatch([item], null, "loupe-1");
    await settle();
    assert.equal(fetches.length, 1);

    runtime.abandonRequests("loupe-1");
    runtime.dispatch([item], null, "loupe-2");
    await settle();
    assert.equal(fetches.length, 2);
  });
});

describe("Translation Runtime: cache/usage persistence and cache-clear flush race", () => {
  it("debounces cache.json writes, persists usage.json without overlap, and tracks cachedCount/cachedBytes/markShown", async () => {
    const usageWrite = deferred();
    const cacheWrites = [];
    const usageWrites = [];
    const { runtime, clock } = makeRig({
      storeOverrides: {
        saveCache: async (entries) => {
          cacheWrites.push(entries);
        },
        saveUsage: async (usage) => {
          usageWrites.push(usage);
          if (usageWrites.length === 1) await usageWrite.promise;
        },
      },
    });
    await runtime.whenLoaded();

    const a = workItem("Cache persistence A.");
    const b = workItem("Cache persistence B.");
    runtime.dispatch([a], null, "loupe-1");
    await settle();
    await settle();

    assert.equal(runtime.cachedCount(), 1);
    assert.ok(runtime.cachedBytes() > 0);
    runtime.markShown([a.key]);

    // First save succeeds at t0; usage write starts and stays in flight.
    runtime.maybeSaveCache(clock.now);
    await settle();
    assert.equal(cacheWrites.length, 1);
    assert.equal(usageWrites.length, 1);

    // Second translation arrives within 3s debounce: cache waits, usage does not overlap in-flight write.
    runtime.dispatch([b], null, "loupe-1");
    await settle();
    await settle();
    clock.now += 2999;
    runtime.maybeSaveCache(clock.now);
    await settle();
    assert.equal(cacheWrites.length, 1);
    assert.equal(usageWrites.length, 1);

    // After debounce and after first usage write finishes, both persist cleanly.
    usageWrite.resolve();
    await settle();
    clock.now += 1;
    runtime.maybeSaveCache(clock.now);
    await settle();
    assert.equal(cacheWrites.length, 2);
    assert.equal(cacheWrites[1].length, 2);
    assert.equal(usageWrites.length, 2);
    assert.equal(usageWrites[1].billed, a.text.length + b.text.length);
  });

  it("flushes cleared cache to disk once an in-flight background cache write finishes", async () => {
    const firstWrite = deferred();
    const writes = [];
    const { runtime, clock } = makeRig({
      storeOverrides: {
        saveCache: async (entries) => {
          writes.push(entries);
          if (writes.length === 1) await firstWrite.promise;
        },
      },
    });
    await runtime.whenLoaded();

    const item = workItem("Will be cleared.");
    runtime.dispatch([item], null, "loupe-1");
    await settle();
    await settle();
    assert.equal(runtime.cachedCount(), 1);

    // Start a background cache write and leave it in flight.
    runtime.maybeSaveCache(clock.now);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].length, 1);

    // User clicks Clear cache while the background write is still in flight.
    runtime.clearCache();
    assert.equal(runtime.cachedCount(), 0);
    assert.equal(runtime.cachedBytes(), 0);
    assert.equal(writes.length, 1, "must not overlap the active saveCache write");

    // Once the active write completes, the cleared state flushes automatically without another poll.
    firstWrite.resolve();
    await settle();
    await settle();
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1], []);
  });

  it("flushes cleared cache even if the in-flight write rejects, without looping on a follow-up error", async () => {
    const firstWrite = deferred();
    let calls = 0;
    const { runtime, clock } = makeRig({
      storeOverrides: {
        saveCache: async () => {
          calls += 1;
          if (calls === 1) return firstWrite.promise;
          throw new Error("disk full");
        },
      },
    });
    await runtime.whenLoaded();

    runtime.dispatch([workItem("Transient write failure.")], null, "loupe-1");
    await settle();
    await settle();

    runtime.maybeSaveCache(clock.now);
    runtime.clearCache();
    firstWrite.reject(new Error("stale"));
    await settle();
    await settle();
    await settle();
    assert.equal(calls, 2, "flushes once after rejection and does not infinite-loop on persistent failure");
  });
});

describe("Translation Runtime: reply translation and v3 ADC probe", () => {
  it("maps missing credentials to setup without touching Loupe error state", async () => {
    const { runtime } = makeRig({ initialCredentials: null });
    const res = await runtime.translateReply({ text: "你好", direction: "send", targetLang: "en", sourceLang: "zh-CN" });
    assert.deepEqual(res, { ok: false, error: "setup" });
    assert.equal(runtime.translationView().error, null);
  });

  it("translates replies and maps abandoned or failed replies without corrupting active Loupe error state", async () => {
    const pendingFetch = deferred();
    let mode = "quota";
    const { runtime } = makeRig({
      fetchImpl: async (_url, options) => {
        const body = JSON.parse(options.body);
        if (mode === "quota") return { status: 429, ok: false, json: async () => ({ error: { code: 429 } }) };
        if (mode === "hang") return pendingFetch.promise;
        return {
          status: 200,
          ok: true,
          json: async () => ({ data: { translations: body.q.map((q) => ({ translatedText: `EN:${q}` })) } }),
        };
      },
    });
    await runtime.whenLoaded();

    // Put Loupe into an active error state ("quota").
    runtime.dispatch([workItem("Trigger Loupe quota.")], null, "loupe-1");
    await settle();
    await settle();
    assert.equal(runtime.translationView().error, "quota");

    // An abandoned reply (sleep resolves immediately without clock advancing -> ABANDONED) maps to "offline"
    // and leaves Loupe's "quota" error intact.
    mode = "hang";
    const abandoned = await runtime.translateReply(
      { text: "请继续", direction: "send", targetLang: "en", sourceLang: "zh-CN" },
      async () => {},
    );
    assert.deepEqual(abandoned, { ok: false, error: "offline" });
    assert.equal(runtime.translationView().error, "quota");

    // A successful reply returns translated text, bumps revision, and still leaves Loupe error untouched.
    mode = "ok";
    const revBefore = runtime.translationView().revision;
    const ok = await runtime.translateReply({ text: "请继续", direction: "send", targetLang: "en", sourceLang: "zh-CN" });
    assert.equal(ok.ok, true);
    assert.equal(ok.text, "EN:请继续");
    assert.ok(runtime.translationView().revision > revBefore);
    assert.equal(runtime.translationView().error, "quota");
  });

  it("clears stale provider errors on a successful v3 ADC probe so translation resumes immediately", async () => {
    let adcOk = false;
    const { runtime, fetchCalls } = makeRig({
      initialCredentials: { provider: "v3", projectId: "my-gcp-project" },
      execImpl: async () => (adcOk ? { code: 0, stdout: "fresh-token\n", stderr: "" } : { code: 1, stdout: "", stderr: "expired" }),
    });
    await runtime.whenLoaded();

    // Failed v3 dispatch sets adc-expired error.
    const item = workItem("Needs ADC token.");
    runtime.dispatch([item], null, "loupe-1");
    await settle();
    await settle();
    assert.equal(runtime.translationView().error, "adc-expired");

    // Failed ADC probe returns { ok: false, reason: "adc-expired" } and keeps error set.
    assert.deepEqual(await runtime.testAdc(), { ok: false, reason: "adc-expired" });
    assert.equal(runtime.translationView().error, "adc-expired");

    // Successful ADC probe clears the stale error and bumps revision so next poll dispatches immediately.
    adcOk = true;
    const revBefore = runtime.translationView().revision;
    assert.deepEqual(await runtime.testAdc(), { ok: true });
    assert.equal(runtime.translationView().error, null);
    assert.ok(runtime.translationView().revision > revBefore);

    runtime.dispatch([item], null, "loupe-1");
    await settle();
    await settle();
    assert.equal(fetchCalls.length, 1);
    assert.equal(runtime.translationView().translations.peek(item.key), "译:Needs ADC token.");
  });

  it("reports gcloud-missing from testAdc when gcloud is unavailable", async () => {
    const { runtime } = makeRig({
      initialCredentials: { provider: "v3", projectId: "my-gcp-project" },
      execImpl: async () => {
        throw new Error("no such file or directory: gcloud");
      },
    });
    await runtime.whenLoaded();
    assert.deepEqual(await runtime.testAdc(), { ok: false, reason: "gcloud-missing" });
  });

  it("ignores an ABANDONED timeout from a closing view's cx.spawn without surfacing an error", async () => {
    const hangingFetch = deferred();
    const { runtime } = makeRig({
      fetchImpl: () => hangingFetch.promise,
      spawnImpl: (task, cx) => cx.spawn(async (acx) => task((ms) => acx.sleep(ms))),
    });
    await runtime.whenLoaded();

    const item = workItem("Closing view timeout.");
    const fakeCx = {
      spawn(fn) {
        // Simulate Herdr cancelling acx.sleep early when the view closes (clock does not advance).
        fn({ sleep: async () => {} });
      },
    };
    runtime.dispatch([item], fakeCx, "loupe-1");
    await settle();
    await settle();
    assert.equal(runtime.isSending(item.key), false);
    assert.equal(runtime.translationView().error, null);
  });

  it("persists secrets, settings, cache, and usage under data/herdr-works/translate/ with createLocalStore", async () => {
    const disk = new Map();
    const clock = { now: Date.parse("2026-12-14T10:00:00Z") };
    const store = () => createLocalStore({
      appHome: "/Users/alice/.config/herdr-app",
      readTextFile: async (p) => (disk.has(p) ? disk.get(p) : null),
      writeTextFile: async (p, text, expected) => {
        if ((disk.has(p) ? disk.get(p) : null) !== expected) throw new Error("stale");
        disk.set(p, text);
      },
      mkdir: async () => {},
    });
    const runtime = createTranslationRuntime({
      store,
      fetch: async (_url, options) => {
        const body = JSON.parse(options.body);
        return {
          status: 200,
          ok: true,
          json: async () => ({ data: { translations: body.q.map((q) => ({ translatedText: `译:${q}` })) } }),
        };
      },
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
      spawn: (task) => task(null),
      now: () => clock.now,
    });

    await runtime.whenLoaded();
    await runtime.saveApiKey("real-store-key");
    runtime.updateSettings((s) => withManualOnly(s, true));
    const item = workItem("Persisted paragraph.");
    runtime.requestTranslation([item.key]);
    runtime.dispatch([item], null, "loupe-1");
    await settle();
    await settle();
    runtime.maybeSaveCache(clock.now);
    await settle();
    await settle();

    const dir = "/Users/alice/.config/herdr-app/data/herdr-works/translate";
    assert.deepEqual(JSON.parse(disk.get(`${dir}/secrets.json`)), { provider: "v2", apiKey: "real-store-key" });
    assert.equal(JSON.parse(disk.get(`${dir}/settings.json`)).manualOnly, true);
    assert.equal(JSON.parse(disk.get(`${dir}/cache.json`)).version, 2);
    assert.equal(JSON.parse(disk.get(`${dir}/cache.json`)).entries.length, 1);
    assert.deepEqual(JSON.parse(disk.get(`${dir}/usage.json`)), { month: "2026-12", billed: item.text.length });
  });
});
