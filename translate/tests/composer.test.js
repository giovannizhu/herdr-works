import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createComposer } from "../mods/translate/core/composer.js";

/** A Composer wired to fakes that record every translation and hc call. */
function rig({ status = "idle", translateWith = (text) => ({ ok: true, text: `EN(${text})` }), hcCode = 0 } = {}) {
  const translations = [];
  const calls = [];
  const composer = createComposer({
    translate: async (request) => {
      translations.push(request);
      return translateWith(request.text);
    },
    hc: async (args) => {
      calls.push(args);
      return { code: hcCode, stderr: hcCode ? "hc failed" : "" };
    },
    target: () => ({ terminal: "t7", agentStatus: status }),
    languages: () => ({ reading: "zh-CN", agent: "en" }),
  });
  // Each run hands the Composer its task's sleep.
  const sleep = async (ms) => calls.push(["wait", ms]);
  const run = { send: () => composer.send(sleep), preview: () => composer.preview(sleep) };
  return { composer, run, translations, calls };
}

describe("Composer", () => {
  it("never translates while the user types", () => {
    const { composer, translations } = rig();
    for (const value of ["先", "先跑", "先跑测试", "先跑测试，再提交。"]) composer.edit(value);
    assert.equal(translations.length, 0);
    assert.equal(composer.state().value, "先跑测试，再提交。");
  });

  it("Send translates once into the Agent Language, sends it, and clears the draft", async () => {
    const { composer, run, translations, calls } = rig();
    composer.edit("先跑测试。");
    await run.send();
    assert.deepEqual(translations, [{ text: "先跑测试。", direction: "send", targetLang: "en" }]);
    assert.deepEqual(calls, [["send", "--", "t7", "EN(先跑测试。)"]]);
    assert.equal(composer.state().value, "");
    assert.equal(composer.state().error, null);
  });

  it("sends Agent-Language text and /slash commands without translating", async () => {
    const { composer, run, translations, calls } = rig();
    composer.edit("Looks good, ship it.");
    await run.send();
    composer.edit("/clear");
    await run.send();
    assert.equal(translations.length, 0);
    assert.deepEqual(calls, [["send", "--", "t7", "Looks good, ship it."], ["send", "--", "t7", "/clear"]]);
  });

  it("Preview shows an editable translation, and Send delivers the edited text without translating again", async () => {
    const { composer, run, translations, calls } = rig();
    composer.edit("先跑测试。");
    await run.preview();
    assert.equal(composer.state().mode, "preview");
    assert.equal(composer.state().source, "先跑测试。");
    assert.equal(composer.state().value, "EN(先跑测试。)");
    composer.edit("Run the unit tests first.");
    await run.send();
    assert.equal(translations.length, 1);
    assert.deepEqual(calls, [["send", "--", "t7", "Run the unit tests first."]]);
    assert.equal(composer.state().mode, "compose");
    assert.equal(composer.state().value, "");
  });

  it("Back leaves the preview and restores what the user wrote", async () => {
    const { composer, run } = rig();
    composer.edit("先跑测试。");
    await run.preview();
    composer.back();
    assert.equal(composer.state().mode, "compose");
    assert.equal(composer.state().value, "先跑测试。");
  });

  it("bumps the revision only when it replaces the text itself, so the view knows to push it", async () => {
    const { composer, run } = rig();
    const start = composer.state().revision;
    composer.edit("先跑测试。");
    assert.equal(composer.state().revision, start);
    await run.preview();
    assert.ok(composer.state().revision > start);
  });

  it("answers a blocked agent by dismissing its menu first", async () => {
    const { composer, run, calls } = rig({ status: "blocked" });
    composer.edit("Use a feature branch.");
    await run.send();
    assert.deepEqual(calls, [["keys", "t7", "esc"], ["wait", 180], ["send", "--force", "--", "t7", "Use a feature branch."]]);
  });

  it("keeps the draft and reports the reason when translation fails, sending nothing", async () => {
    const { composer, run, calls } = rig({ translateWith: () => ({ ok: false, error: "auth" }) });
    composer.edit("先跑测试。");
    await run.send();
    assert.deepEqual(calls, []);
    assert.equal(composer.state().value, "先跑测试。");
    assert.deepEqual(composer.state().error, { stage: "translate", reason: "auth" });
  });

  it("keeps the draft when delivery fails", async () => {
    const { composer, run } = rig({ hcCode: 1 });
    composer.edit("ship it");
    await run.send();
    assert.equal(composer.state().value, "ship it");
    assert.deepEqual(composer.state().error, { stage: "send", reason: "hc failed" });
  });

  it("ignores a second Send while the first is in flight", async () => {
    const { composer, run, calls } = rig();
    composer.edit("ship it");
    await Promise.all([run.send(), run.send()]);
    assert.equal(calls.length, 1);
  });

  it("does nothing without a target terminal", async () => {
    const translations = [];
    const composer = createComposer({
      translate: async (r) => (translations.push(r), { ok: true, text: "x" }),
      hc: async () => ({ code: 0 }),
      target: () => ({ terminal: null }),
      languages: () => ({ agent: "en" }),
    });
    composer.edit("先跑测试。");
    await composer.send();
    assert.equal(translations.length, 0);
    assert.deepEqual(composer.state().error, { stage: "send", reason: "no-target" });
  });
});
