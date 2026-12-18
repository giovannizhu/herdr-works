import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTranslationService, requestTimeout } from "../mods/translate/core/translation-service.js";
import { createAdcToken } from "../mods/translate/core/adc-token.js";

const V3_URL = "https://translation.googleapis.com/v3/projects/my-project-123/locations/global:translateText";
const PRINT_TOKEN = ["auth", "application-default", "print-access-token"];
const MINUTE = 60 * 1000;

/** A fake `fetch` that records each call and answers with `reply(body, n)`. */
function fakeFetch(reply) {
  const calls = [];
  const fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, options, body });
    const answer = reply(body, calls.length);
    if (answer instanceof Error) throw answer;
    const { status = 200, json } = answer;
    return { status, ok: status >= 200 && status < 300, json: async () => json };
  };
  return { fetch, calls };
}

/** A fake `exec` that answers `gcloud` with `reply(n)`: an ExecResult or an Error to reject with. */
function fakeExec(reply) {
  const calls = [];
  const exec = async (command, args, options) => {
    calls.push({ command, args, options });
    const answer = reply(calls.length);
    if (answer instanceof Error) throw answer;
    return { code: 0, stderr: "", ...answer };
  };
  return { exec, calls };
}

const tokens = (n) => ({ stdout: `ya29.token-${n}\n` });
const echoV3 = (translate) => (body) => ({ json: { translations: body.contents.map((c) => ({ translatedText: translate(c), detectedLanguageCode: "en" })) } });
const read = (text) => ({ text, direction: "read", targetLang: "zh-CN" });

function clock(start = 1_000_000) {
  const c = { t: start, now: () => c.t };
  return c;
}

function v3Service({ fetch, exec, now = () => 0, ...extra }) {
  const adc = createAdcToken({ exec, now });
  return createTranslationService({ fetch, credentials: () => ({ provider: "v3", projectId: "my-project-123" }), adc, ...extra });
}

describe("Translation Service: Google v3 with gcloud ADC", () => {
  it("posts html contents to the project's global translateText with a Bearer token and x-goog-user-project", async () => {
    const { fetch, calls } = fakeFetch(echoV3(() => "构建完成。"));
    const { exec, calls: execs } = fakeExec(tokens);
    const results = await v3Service({ fetch, exec }).translate([read("The build finished.")]);
    assert.deepEqual(results, [{ ok: true, text: "构建完成。", cached: false }]);
    assert.equal(execs.length, 1);
    assert.equal(execs[0].command, "gcloud");
    assert.deepEqual(execs[0].args, PRINT_TOKEN);
    assert.equal(execs[0].options.on, null, "the token is always minted on this device");
    const { url, options, body } = calls[0];
    assert.equal(url, V3_URL);
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, "Bearer ya29.token-1");
    assert.equal(options.headers["x-goog-user-project"], "my-project-123");
    assert.equal(options.headers["Content-Type"], "application/json");
    assert.equal("X-Goog-Api-Key" in options.headers, false);
    assert.deepEqual(body, { contents: ["The build finished."], targetLanguageCode: "zh-CN", mimeType: "text/html" });
  });

  it("names the source language only for a Composer reply that has one", async () => {
    const { fetch, calls } = fakeFetch(echoV3(() => "Run the tests."));
    const { exec } = fakeExec(tokens);
    await v3Service({ fetch, exec }).translate([{ text: "先跑测试。", direction: "send", targetLang: "en", sourceLang: "zh-CN" }]);
    assert.deepEqual(calls[0].body, { contents: ["先跑测试。"], targetLanguageCode: "en", mimeType: "text/html", sourceLanguageCode: "zh-CN" });
  });

  it("round-trips Shielded Spans the same way v2 does", async () => {
    const { fetch, calls } = fakeFetch(echoV3((c) => c.replace("Run", "运行")));
    const { exec } = fakeExec(tokens);
    const [result] = await v3Service({ fetch, exec }).translate([read("Run `npm test` now.")]);
    assert.deepEqual(calls[0].body.contents, ['Run <b translate="no">Z0</b> now.']);
    assert.equal(result.text, "运行 `npm test` now.");
  });

  it("reuses one token for about 50 minutes, then asks gcloud for a fresh one", async () => {
    const c = clock();
    const { fetch, calls } = fakeFetch(echoV3((x) => x));
    const { exec, calls: execs } = fakeExec(tokens);
    const svc = v3Service({ fetch, exec, now: c.now });
    await svc.translate([read("One.")]);
    c.t += 49 * MINUTE;
    await svc.translate([read("Two.")]);
    assert.equal(execs.length, 1);
    c.t += 2 * MINUTE;
    await svc.translate([read("Three.")]);
    assert.equal(execs.length, 2);
    assert.deepEqual(calls.map((call) => call.options.headers.Authorization), ["Bearer ya29.token-1", "Bearer ya29.token-1", "Bearer ya29.token-2"]);
  });

  it("drops a token Google rejected, so the user's next Retry mints a new one", async () => {
    const { fetch, calls } = fakeFetch((body, n) => (n === 1 ? { status: 401, json: { error: { code: 401, status: "UNAUTHENTICATED" } } } : echoV3((x) => x)(body)));
    const { exec, calls: execs } = fakeExec(tokens);
    const svc = v3Service({ fetch, exec });
    const [failed] = await svc.translate([read("One.")]);
    assert.deepEqual(failed, { ok: false, error: "adc-expired" });
    assert.equal(calls.length, 1, "no automatic retry");
    assert.equal(execs.length, 1);
    const [retried] = await svc.translate([read("One.")]);
    assert.equal(retried.ok, true);
    assert.equal(execs.length, 2);
    assert.equal(calls[1].options.headers.Authorization, "Bearer ya29.token-2");
  });

  it("reports adc-expired without calling Google when gcloud cannot print a token", async () => {
    const failures = [
      () => ({ code: 1, stdout: "", stderr: "ERROR: (gcloud.auth.application-default.print-access-token) Reauthentication failed." }),
      () => new Error("`herdr.exec`: cannot run gcloud: No such file or directory (os error 2)"),
      () => ({ code: 0, stdout: "\n" }),
    ];
    for (const failure of failures) {
      const { fetch, calls } = fakeFetch(echoV3((x) => x));
      const { exec, calls: execs } = fakeExec(failure);
      const results = await v3Service({ fetch, exec }).translate([read("One."), read("Two.")]);
      assert.deepEqual(results, [{ ok: false, error: "adc-expired" }, { ok: false, error: "adc-expired" }]);
      assert.equal(calls.length, 0);
      assert.equal(execs.length, 1, "one gcloud attempt per translate call, never a loop");
    }
  });

  it("stops at the first failure: later batches of the same call are not sent", async () => {
    const { fetch, calls } = fakeFetch(echoV3((x) => x));
    const { exec, calls: execs } = fakeExec(() => ({ code: 1, stdout: "" }));
    const results = await v3Service({ fetch, exec }).translate([read("One."), { text: "Two.", direction: "read", targetLang: "ja" }]);
    assert.deepEqual(results.map((r) => r.error), ["adc-expired", "adc-expired"]);
    assert.equal(execs.length + calls.length, 1);
  });

  it("asks gcloud again after a failure only when the user retries", async () => {
    const { fetch } = fakeFetch(echoV3((x) => x));
    const { exec, calls: execs } = fakeExec((n) => (n === 1 ? { code: 1, stdout: "" } : tokens(n)));
    const svc = v3Service({ fetch, exec });
    assert.equal((await svc.translate([read("One.")]))[0].error, "adc-expired");
    assert.equal(execs.length, 1);
    assert.equal((await svc.translate([read("One.")]))[0].ok, true);
  });

  it("reports auth without a Project ID and never runs gcloud", async () => {
    const { fetch, calls } = fakeFetch(echoV3((x) => x));
    const { exec, calls: execs } = fakeExec(tokens);
    const svc = createTranslationService({ fetch, credentials: () => ({ provider: "v3", projectId: "" }), adc: createAdcToken({ exec }) });
    assert.deepEqual(await svc.translate([read("One.")]), [{ ok: false, error: "auth" }]);
    assert.equal(calls.length + execs.length, 0);
  });
});

describe("Translation Service: v3 errors", () => {
  const v3Error = (code, status, extra = {}) => () => ({ status: code, json: { error: { code, status, message: "error", ...extra } } });
  const cases = [
    ["a 403 permission denial", v3Error(403, "PERMISSION_DENIED"), "auth"],
    ["a 403 disabled API", v3Error(403, "PERMISSION_DENIED", { details: [{ reason: "SERVICE_DISABLED" }] }), "auth"],
    ["a 429", v3Error(429, "RESOURCE_EXHAUSTED"), "quota"],
    ["a quota reason on a 403", v3Error(403, "PERMISSION_DENIED", { details: [{ reason: "RATE_LIMIT_EXCEEDED" }] }), "quota"],
    ["a 401", v3Error(401, "UNAUTHENTICATED"), "adc-expired"],
    ["a network failure", () => new Error("error sending request"), "offline"],
    ["a 503", v3Error(503, "UNAVAILABLE"), "unknown"],
    ["a malformed body", () => ({ json: { nope: true } }), "unknown"],
  ];
  for (const [name, reply, kind] of cases) {
    it(`normalizes ${name} to '${kind}'`, async () => {
      const { fetch, calls } = fakeFetch(reply);
      const { exec } = fakeExec(tokens);
      const results = await v3Service({ fetch, exec }).translate([read("One."), read("Two.")]);
      assert.deepEqual(results.map((r) => [r.ok, r.error]), [[false, kind], [false, kind]]);
      assert.equal(calls.length, 1, "no retry");
    });
  }

  it("treats a gcloud call or request that outlives the timeout as offline", async () => {
    const hung = { exec: () => new Promise(() => {}) };
    const svc = createTranslationService({
      fetch: () => new Promise(() => {}),
      credentials: () => ({ provider: "v3", projectId: "my-project-123" }),
      adc: createAdcToken(hung),
      timeout: () => Promise.resolve(),
    });
    assert.deepEqual(await svc.translate([read("One.")]), [{ ok: false, error: "offline" }]);
  });
});

describe("gcloud ADC test", () => {
  it("reports ready with a fresh token and caches it for translation", async () => {
    const { exec, calls } = fakeExec(tokens);
    const adc = createAdcToken({ exec });
    assert.deepEqual(await adc.test(), { ok: true });
    await adc.token();
    assert.equal(calls.length, 1);
  });

  it("always asks gcloud, even with a cached token", async () => {
    const { exec, calls } = fakeExec(tokens);
    const adc = createAdcToken({ exec });
    await adc.token();
    await adc.test();
    assert.equal(calls.length, 2);
  });

  it("tells a missing gcloud apart from expired credentials", async () => {
    const missing = createAdcToken(fakeExec(() => new Error("`herdr.exec`: cannot run gcloud: No such file or directory (os error 2)")));
    assert.deepEqual(await missing.test(), { ok: false, reason: "gcloud-missing" });
    const expired = createAdcToken(fakeExec(() => ({ code: 1, stdout: "", stderr: "Reauthentication failed. cannot prompt during non-interactive execution." })));
    assert.deepEqual(await expired.test(), { ok: false, reason: "adc-expired" });
  });

  it("never echoes the token", async () => {
    const result = await createAdcToken(fakeExec(tokens)).test();
    assert.equal(JSON.stringify(result).includes("ya29"), false);
  });
});

describe("Request timeout from a view's sleep", () => {
  it("counts a sleep that ran its full time as offline", async () => {
    const c = clock();
    const svc = createTranslationService({ fetch: () => new Promise(() => {}), credentials: () => ({ provider: "v2", apiKey: "test-key" }) });
    const late = requestTimeout(async (ms) => {
      c.t += ms;
    }, 12000, c.now);
    assert.deepEqual(await svc.translate([read("One.")], { timeout: late }), [{ ok: false, error: "offline" }]);
  });

  it("reports abandoned, not offline, when the sleep ends early or is dropped because its view closed (a Loupe move)", async () => {
    const c = clock();
    const svc = createTranslationService({ fetch: () => new Promise(() => {}), credentials: () => ({ provider: "v2", apiKey: "test-key" }) });
    const early = requestTimeout(async () => {
      c.t += 300;
    }, 12000, c.now);
    assert.deepEqual(await svc.translate([read("One.")], { timeout: early }), [{ ok: false, error: "abandoned" }]);
    const dropped = requestTimeout(async () => {
      throw new Error("task dropped");
    }, 12000, c.now);
    assert.deepEqual(await svc.translate([read("Two.")], { timeout: dropped }), [{ ok: false, error: "abandoned" }]);
  });

  it("caches nothing for an abandoned request, so the next view sends it again", async () => {
    const c = clock();
    let answer = () => new Promise(() => {});
    const svc = createTranslationService({ fetch: (...args) => answer(...args), credentials: () => ({ provider: "v2", apiKey: "test-key" }) });
    await svc.translate([read("One.")], { timeout: requestTimeout(async () => { c.t += 1; }, 12000, c.now) });
    const { fetch, calls } = fakeFetch(() => ({ json: { data: { translations: [{ translatedText: "一。" }] } } }));
    answer = fetch;
    assert.deepEqual(await svc.translate([read("One.")]), [{ ok: true, text: "一。", cached: false }]);
    assert.equal(calls.length, 1);
  });
});
