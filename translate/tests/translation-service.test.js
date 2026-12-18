import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTranslationService } from "../mods/translate/core/translation-service.js";
import { createTranslationCache, cacheKey, termsVersion } from "../mods/translate/core/translation-cache.js";
import { DEFAULT_PROTECTED_TERMS } from "../mods/translate/core/shield.js";

const V2_URL = "https://translation.googleapis.com/language/translate/v2";

/** A fake `fetch` that records each call and answers with `reply(body, call)`. */
function fakeFetch(reply) {
  const calls = [];
  const fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, options, body });
    const answer = reply(body, calls.length);
    if (answer instanceof Error) throw answer;
    const { status = 200, json } = answer;
    return { status, ok: status >= 200 && status < 300, url, text: async () => JSON.stringify(json), json: async () => json };
  };
  return { fetch, calls };
}

/** Answers every `q` with `translate(q)`, the way v2 does. */
const echo = (translate) => (body) => ({ json: { data: { translations: body.q.map((q) => ({ translatedText: translate(q) })) } } });

function service(fetch, extra = {}) {
  return createTranslationService({ fetch, credentials: () => ({ provider: "v2", apiKey: "test-key" }), ...extra });
}

describe("Translation Service: Google v2 requests", () => {
  it("sends a Composer reply (send direction) to the Agent Language, letting Google detect the source", async () => {
    const { fetch, calls } = fakeFetch(echo(() => "Run the tests first."));
    const [result] = await service(fetch).translate([{ text: "先跑测试。", direction: "send", targetLang: "en" }]);
    assert.deepEqual(calls[0].body, { q: ["先跑测试。"], target: "en", format: "html" });
    assert.deepEqual(result, { ok: true, text: "Run the tests first.", cached: false });
  });

  it("posts html with the API key header, target language, and no source on read", async () => {
    const { fetch, calls } = fakeFetch(echo(() => "构建完成。"));
    const results = await service(fetch).translate([{ text: "The build finished.", direction: "read", targetLang: "zh-CN" }]);
    assert.equal(calls.length, 1);
    const { url, options, body } = calls[0];
    assert.equal(url, V2_URL);
    assert.equal(options.method, "POST");
    assert.equal(options.headers["X-Goog-Api-Key"], "test-key");
    assert.equal(options.headers["Content-Type"], "application/json");
    assert.deepEqual(body, { q: ["The build finished."], target: "zh-CN", format: "html" });
    assert.equal("source" in body, false);
    assert.deepEqual(results, [{ ok: true, text: "构建完成。", cached: false }]);
  });

  it("never puts the key in the URL", async () => {
    const { fetch, calls } = fakeFetch(echo((q) => q));
    await service(fetch).translate([{ text: "Hello there.", direction: "read", targetLang: "zh-CN" }]);
    assert.equal(calls[0].url.includes("test-key"), false);
  });

  it("batches requests for the same target into one call and keeps their order", async () => {
    const { fetch, calls } = fakeFetch(echo((q) => `[${q}]`));
    const results = await service(fetch).translate([
      { text: "First paragraph.", direction: "read", targetLang: "zh-CN" },
      { text: "Second paragraph.", direction: "read", targetLang: "zh-CN" },
    ]);
    assert.equal(calls.length, 1);
    assert.deepEqual(results.map((r) => r.text), ["[First paragraph.]", "[Second paragraph.]"]);
  });
});

const read = (text) => ({ text, direction: "read", targetLang: "zh-CN" });
const Z = (n) => `<b translate="no">Z${n}</b>`;

describe("Translation Service: Shielded Spans", () => {
  it("wraps code, paths, flags, URLs, identifiers, and Protected Terms as Z placeholders", async () => {
    const { fetch, calls } = fakeFetch(echo((q) => q));
    await service(fetch).translate([
      read("Run `npm test` in src/core/app.js with --watch, see https://example.com/docs."),
      read("Set MAX_RETRIES in readConfig() and keep the Herdr worktree."),
    ]);
    assert.deepEqual(calls[0].body.q, [
      `Run ${Z(0)} in ${Z(1)} with ${Z(2)}, see ${Z(3)}.`,
      `Set ${Z(0)} in ${Z(1)} and keep the ${Z(2)} ${Z(3)}.`,
    ]);
  });

  it("leaves slashed prose words alone but still shields absolute and home paths", async () => {
    const { fetch, calls } = fakeFetch(echo((q) => q));
    await service(fetch).translate([
      read("Read/write access and/or a plan at 50/month."),
      read("Edit /etc/hosts, ~/.zshrc and (/tmp/out.log) or \"/var/run\"."),
    ]);
    assert.deepEqual(calls[0].body.q, [
      "Read/write access and/or a plan at 50/month.",
      `Edit ${Z(0)}, ${Z(1)} and (${Z(2)}) or "${Z(3)}".`,
    ]);
  });

  it("restores every span verbatim even when the translation reorders the placeholders", async () => {
    const { fetch } = fakeFetch(() => ({ json: { data: { translations: [{ translatedText: `在 ${Z(1)} 里运行 ${Z(0)}。` }] } } }));
    const [result] = await service(fetch).translate([read("Run `npm test` in src/core/app.js.")]);
    assert.equal(result.text, "在 src/core/app.js 里运行 `npm test`。");
  });

  it("escapes prose markup on the way out and unescapes HTML entities on the way back", async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: { data: { translations: [{ translatedText: "如果 a &lt; b &amp;&amp; c &gt; d，就说 &quot;好&quot; 或 &#39;行&#39;。" }] } } }));
    const [result] = await service(fetch).translate([read("If a < b && c > d, say \"yes\" or 'ok'.")]);
    assert.deepEqual(calls[0].body.q, ["If a &lt; b &amp;&amp; c &gt; d, say \"yes\" or 'ok'."]);
    assert.equal(result.text, "如果 a < b && c > d，就说 \"好\" 或 '行'。");
  });

  it("keeps row breaks inside a paragraph as <br> and restores them as newlines", async () => {
    const { fetch, calls } = fakeFetch(echo((q) => q.replace("One", "一").replace("Two", "二")));
    const [result] = await service(fetch).translate([read("One item\nTwo item")]);
    assert.deepEqual(calls[0].body.q, ["One item<br>Two item"]);
    assert.equal(result.text, "一 item\n二 item");
  });

  it("sends only the words of a list: markers and indentation stay home and come back on every line", async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: { data: { translations: [{ translatedText: `接下来：<br> 运行 ${Z(0)}。<br>更新变更日志。` }] } } }));
    const [result] = await service(fetch).translate([read("  Next steps:\n  1. Run `npm test`.\n  2. Update the changelog.")]);
    assert.deepEqual(calls[0].body.q, [`Next steps:<br>Run ${Z(0)}.<br>Update the changelog.`]);
    assert.equal(result.text, "  接下来：\n  1. 运行 `npm test`。\n  2. 更新变更日志。");
  });

  it("keeps an agent's bullet out of the request", async () => {
    const { fetch, calls } = fakeFetch(echo(() => "构建完成。"));
    const [result] = await service(fetch).translate([read("⏺ The build finished.")]);
    assert.deepEqual(calls[0].body.q, ["The build finished."]);
    assert.equal(result.text, "⏺ 构建完成。");
  });

  it("shows a translation whose lines Google merged without guessing where each marker goes", async () => {
    const { fetch } = fakeFetch(() => ({ json: { data: { translations: [{ translatedText: "检查失败，验证器未修剪。" }] } } }));
    const [result] = await service(fetch).translate([read("- The check failed.\n- The verifier was not trimmed.")]);
    assert.equal(result.text, "- 检查失败，验证器未修剪。");
  });

  it("uses placeholders without a leading digit and drops the 'code ' Google inserts before one (ZH to EN regression)", async () => {
    const { fetch, calls } = fakeFetch(() => ({ json: { data: { translations: [{ translatedText: `Please run code ${Z(0)} first, then check code ${Z(1)}.` }] } } }));
    const [result] = await service(fetch).translate([{ text: "请先运行 `make build`，然后检查 dist/out.log。", direction: "send", targetLang: "en" }]);
    assert.match(calls[0].body.q[0], /<b translate="no">Z0<\/b>/);
    assert.equal(result.text, "Please run `make build` first, then check dist/out.log.");
  });

  it("keeps a real 'code' word the source had before a span", async () => {
    const { fetch } = fakeFetch(echo((q) => q));
    const [result] = await service(fetch).translate([{ text: "Read the code `main.rs` now.", direction: "send", targetLang: "en" }]);
    assert.equal(result.text, "Read the code `main.rs` now.");
  });

  it("appends a span the translation lost instead of dropping it", async () => {
    const { fetch } = fakeFetch(() => ({ json: { data: { translations: [{ translatedText: "运行测试。" }] } } }));
    const [result] = await service(fetch).translate([read("Run `npm test`.")]);
    assert.equal(result.text, "运行测试。 `npm test`");
  });
});

describe("Translation Service: cache", () => {
  const reply = echo((q) => `译:${q}`);

  it("answers a repeated paragraph from the cache without calling Google", async () => {
    const { fetch, calls } = fakeFetch(reply);
    const svc = service(fetch);
    await svc.translate([read("The build finished.")]);
    const [again] = await svc.translate([read("The build finished.")]);
    assert.equal(calls.length, 1);
    assert.deepEqual(again, { ok: true, text: "译:The build finished.", cached: true });
  });

  it("normalizes spacing inside a line, so a re-spaced paragraph is still a hit", async () => {
    const { fetch, calls } = fakeFetch(reply);
    const svc = service(fetch);
    await svc.translate([read("The build   finished.")]);
    await svc.translate([read("The build finished. ")]);
    assert.equal(calls.length, 1);
  });

  it("misses when only the Line Structure differs: a line break or an indent changes what is shown", async () => {
    const { fetch, calls } = fakeFetch(reply);
    const svc = service(fetch);
    await svc.translate([read("- The build finished. - Tag it.")]);
    await svc.translate([read("- The build finished.\n- Tag it.")]);
    await svc.translate([read("- The build finished.\n  - Tag it.")]);
    assert.equal(calls.length, 3);
  });

  it("misses when the direction, target language, or Protected Terms differ", async () => {
    const { fetch, calls } = fakeFetch(reply);
    let terms = ["Herdr"];
    const svc = service(fetch, { protectedTerms: () => terms });
    await svc.translate([read("Open the panel.")]);
    await svc.translate([{ text: "Open the panel.", direction: "send", targetLang: "zh-CN" }]);
    await svc.translate([{ text: "Open the panel.", direction: "read", targetLang: "ja" }]);
    terms = ["Herdr", "panel"];
    await svc.translate([read("Open the panel.")]);
    assert.equal(calls.length, 4);
  });

  it("keys entries the way the Loupe Engine looks them up", async () => {
    const { fetch } = fakeFetch(reply);
    const store = createTranslationCache();
    const svc = service(fetch, { cache: store });
    await svc.translate([read("The build finished.")]);
    const key = cacheKey({ text: "The build finished.", direction: "read", targetLang: "zh-CN" }, termsVersion(DEFAULT_PROTECTED_TERMS));
    assert.equal(store.get(key), "译:The build finished.");
  });

  it("evicts the least recently used entry beyond its bound", async () => {
    const { fetch, calls } = fakeFetch(reply);
    const svc = service(fetch, { cache: createTranslationCache({ maxEntries: 2 }) });
    await svc.translate([read("One.")]);
    await svc.translate([read("Two.")]);
    await svc.translate([read("One.")]); // touch One, so Two is oldest
    await svc.translate([read("Three.")]);
    await svc.translate([read("One.")]);
    assert.equal(calls.length, 3);
    await svc.translate([read("Two.")]);
    assert.equal(calls.length, 4);
  });

  it("round-trips its entries through JSON for the local cache file", () => {
    const cache = createTranslationCache();
    cache.set("k1", "一");
    cache.set("k2", "二");
    const restored = createTranslationCache({ entries: JSON.parse(JSON.stringify(cache.toJSON())) });
    assert.equal(restored.get("k1"), "一");
    assert.equal(restored.get("k2"), "二");
  });
});

describe("Translation Service: errors", () => {
  const googleError = (status, reason, message = "error") => () => ({ status, json: { error: { code: status, message, errors: [{ reason }] } } });

  const cases = [
    ["a 401", googleError(401, "unauthorized"), "auth"],
    ["a 403 permission denial", googleError(403, "forbidden", "Requests to this API are blocked."), "auth"],
    ["a 400 invalid key", googleError(400, "badRequest", "API key not valid. Please pass a valid API key."), "auth"],
    ["a 429", googleError(429, "rateLimitExceeded"), "quota"],
    ["a 403 daily limit", googleError(403, "dailyLimitExceeded"), "quota"],
    ["a network failure", () => new Error("error sending request"), "offline"],
    ["a 500", googleError(500, "backendError"), "unknown"],
  ];
  for (const [name, reply, kind] of cases) {
    it(`normalizes ${name} to '${kind}' for every request in the batch`, async () => {
      const { fetch } = fakeFetch(reply);
      const results = await service(fetch).translate([read("One."), read("Two.")]);
      assert.deepEqual(results.map((r) => [r.ok, r.error]), [[false, kind], [false, kind]]);
    });
  }

  it("treats a request that outlives the timeout as offline", async () => {
    const fetch = () => new Promise(() => {});
    const svc = service(fetch, { timeout: () => Promise.resolve() });
    const [result] = await svc.translate([read("One.")]);
    assert.deepEqual(result, { ok: false, error: "offline" });
  });

  it("never retries on its own and caches nothing from a failure", async () => {
    const { fetch, calls } = fakeFetch((_body, n) => (n === 1 ? googleError(403, "forbidden")() : echo((q) => `译:${q}`)(_body)));
    const svc = service(fetch);
    const [failed] = await svc.translate([read("One.")]);
    assert.equal(failed.ok, false);
    assert.equal(calls.length, 1);
    const [retried] = await svc.translate([read("One.")]);
    assert.deepEqual(retried, { ok: true, text: "译:One.", cached: false });
  });

  it("calls nothing and reports auth without credentials", async () => {
    const { fetch, calls } = fakeFetch(echo((q) => q));
    const svc = createTranslationService({ fetch, credentials: () => null });
    const [result] = await svc.translate([read("One.")]);
    assert.deepEqual(result, { ok: false, error: "auth" });
    assert.equal(calls.length, 0);
  });
});
