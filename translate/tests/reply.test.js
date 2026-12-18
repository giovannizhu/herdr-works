import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { planReply, runReply, REPLY_ESC_SETTLE_MS } from "../mods/translate/core/reply.js";

const languages = { reading: "zh-CN", agent: "en" };

describe("planReply: what the Composer sends", () => {
  it("passes Agent-Language text through untouched, with no translation", () => {
    const plan = planReply({ text: "Use pnpm, not npm.", terminal: "t7", agentStatus: "idle", languages });
    assert.equal(plan.translate, null);
    assert.deepEqual(plan.steps, [{ hc: ["send", "--", "t7", "Use pnpm, not npm."] }]);
  });

  it("passes a /slash command through untouched, even when it is not in the Agent Language", () => {
    const plan = planReply({ text: "/compact 保留最近的计划", terminal: "t7", agentStatus: "done", languages });
    assert.equal(plan.translate, null);
    assert.deepEqual(plan.steps, [{ hc: ["send", "--", "t7", "/compact 保留最近的计划"] }]);
  });

  it("asks for one send-direction translation into the Agent Language before sending other text", () => {
    const plan = planReply({ text: "  先跑测试，再提交。 ", terminal: "t7", agentStatus: "idle", languages });
    assert.deepEqual(plan.translate, { text: "先跑测试，再提交。", direction: "send", targetLang: "en" });
    assert.deepEqual(plan.steps, []);
  });

  it("sends the translation once it is given", () => {
    const plan = planReply({ text: "先跑测试，再提交。", translation: "Run the tests first, then commit.", terminal: "t7", agentStatus: "working", languages });
    assert.equal(plan.translate, null);
    assert.deepEqual(plan.steps, [{ hc: ["send", "--", "t7", "Run the tests first, then commit."] }]);
  });

  it("dismisses a blocked agent's menu first: keys esc, a ~180ms pause, then send --force", () => {
    const plan = planReply({ text: "Use a feature branch instead.", terminal: "t7", agentStatus: "blocked", languages });
    assert.equal(REPLY_ESC_SETTLE_MS, 180);
    assert.deepEqual(plan.steps, [
      { hc: ["keys", "t7", "esc"] },
      { wait: 180 },
      { hc: ["send", "--force", "--", "t7", "Use a feature branch instead."] },
    ]);
  });

  it("answers a blocked menu choice with that digit alone", () => {
    const plan = planReply({ choice: 2, terminal: "t7", agentStatus: "blocked", languages });
    assert.deepEqual(plan.steps, [{ hc: ["keys", "t7", "2"] }]);
  });

  it("treats a bare digit typed while blocked on a menu as that choice", () => {
    const blockedMenu = { choices: [{ key: "1" }, { key: "2" }, { key: "3" }] };
    assert.deepEqual(planReply({ text: " 3 ", terminal: "t7", agentStatus: "blocked", blockedMenu, languages }).steps, [{ hc: ["keys", "t7", "3"] }]);
    // Not one of the menu's choices: free text.
    assert.equal(planReply({ text: "4", terminal: "t7", agentStatus: "blocked", blockedMenu, languages }).steps[0].hc[2], "esc");
  });

  it("addresses a remote terminal by its machine-prefixed id", () => {
    const plan = planReply({ text: "continue", terminal: "vps/t7", agentStatus: "idle", languages });
    assert.deepEqual(plan.steps, [{ hc: ["send", "--", "vps/t7", "continue"] }]);
  });

  it("plans nothing without text or a target terminal", () => {
    assert.deepEqual(planReply({ text: "   ", terminal: "t7", languages }), { translate: null, steps: [] });
    assert.deepEqual(planReply({ text: "hi", terminal: null, languages }), { translate: null, steps: [] });
  });

  it("defaults the Agent Language to English", () => {
    const plan = planReply({ text: "继续", terminal: "t7" });
    assert.equal(plan.translate.targetLang, "en");
  });
});

describe("runReply: delivering the steps", () => {
  it("runs each hc call in order and waits between them", async () => {
    const log = [];
    const result = await runReply(
      [{ hc: ["keys", "t7", "esc"] }, { wait: 180 }, { hc: ["send", "--force", "--", "t7", "go"] }],
      { hc: async (args) => (log.push(args.join(" ")), { code: 0 }), sleep: async (ms) => log.push(`wait ${ms}`) },
    );
    assert.deepEqual(result, { ok: true });
    assert.deepEqual(log, ["keys t7 esc", "wait 180", "send --force -- t7 go"]);
  });

  it("stops at the first failed call and reports its stderr", async () => {
    const log = [];
    const result = await runReply(
      [{ hc: ["keys", "t7", "esc"] }, { wait: 180 }, { hc: ["send", "--", "t7", "go"] }],
      { hc: async (args) => (log.push(args[0]), { code: 1, stderr: "no such terminal\n" }), sleep: async () => log.push("wait") },
    );
    assert.deepEqual(result, { ok: false, error: "no such terminal" });
    assert.deepEqual(log, ["keys"]);
  });

  it("reports a call that could not start", async () => {
    const result = await runReply([{ hc: ["send", "--", "t7", "go"] }], { hc: async () => { throw new Error("unreachable"); }, sleep: async () => {} });
    assert.equal(result.ok, false);
    assert.match(result.error, /unreachable/);
  });
});
