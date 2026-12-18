import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { importEnvApiKey } from "../mods/translate/core/env-import.js";
import { createTranslationService } from "../mods/translate/core/translation-service.js";
import { createAdcToken } from "../mods/translate/core/adc-token.js";
import { createLocalStore } from "../mods/translate/core/local-store.js";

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

/** What a login shell prints: rc-file noise around the marked value. */
const shellPrints = (value, noise = "Welcome back!\n") => ({ stdout: `${noise}\u001e${value}\u001e\n` });

describe("Environment key import", () => {
  it("asks the user's login shell for GOOGLE_TRANSLATE_API_KEY on this device", async () => {
    const { exec, calls } = fakeExec(() => shellPrints("AIza-from-shell"));
    assert.deepEqual(await importEnvApiKey({ exec }), { ok: true, apiKey: "AIza-from-shell" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.on, null);
    assert.match(calls[0].args.join(" "), /GOOGLE_TRANSLATE_API_KEY/);
  });

  it("ignores whatever the shell's rc files print around the value", async () => {
    const { exec } = fakeExec(() => shellPrints("  key-with-spaces  ", "nvm: using node 22\n\u001b[32mhi\u001b[0m\n"));
    assert.deepEqual(await importEnvApiKey({ exec }), { ok: true, apiKey: "key-with-spaces" });
  });

  it("reports missing when the variable is unset or empty", async () => {
    assert.deepEqual(await importEnvApiKey(fakeExec(() => shellPrints(""))), { ok: false, reason: "missing" });
  });

  it("reports shell-failed when the shell cannot run or prints no marker", async () => {
    assert.deepEqual(await importEnvApiKey(fakeExec(() => new Error("cannot run sh"))), { ok: false, reason: "shell-failed" });
    assert.deepEqual(await importEnvApiKey(fakeExec(() => ({ code: 1, stdout: "" }))), { ok: false, reason: "shell-failed" });
  });

  it("is the only path that runs a shell: loading, translating, and testing nothing else reads the environment", async () => {
    const { exec, calls } = fakeExec(() => shellPrints("AIza-from-shell"));
    const files = new Map();
    const store = createLocalStore({
      appHome: "/Users/alice/.config/herdr-app",
      readTextFile: async (path) => files.get(path) ?? null,
      writeTextFile: async (path, text) => void files.set(path, text),
      mkdir: async () => {},
    });
    await store.loadCredentials();
    await store.loadSettings();
    const svc = createTranslationService({
      fetch: async () => ({ ok: true, status: 200, json: async () => ({ data: { translations: [{ translatedText: "x" }] } }) }),
      credentials: () => ({ provider: "v2", apiKey: "saved-key" }),
      adc: createAdcToken({ exec }),
    });
    await svc.translate([{ text: "Hello.", direction: "read", targetLang: "zh-CN" }]);
    assert.equal(calls.length, 0);
  });
});
