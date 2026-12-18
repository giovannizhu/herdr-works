// The Composer's behaviour: what the user wrote, an optional editable preview of its translation,
// and sending it to the Target Terminal. Nothing is translated while the user types: only Send
// (when the text needs it) and Preview call `translate`, once each. GPUI-free; the view keeps
// the text box in step with `state().value` whenever `state().revision` moves.

import { planReply, replyTranslation, runReply } from "./reply.js";

const noSleep = () => Promise.resolve();

/**
 * `createComposer({ translate, hc, target, languages })`
 * - `translate(request, sleep) -> { ok, text } | { ok: false, error }`: one send-direction request.
 * - `hc(args) -> { code, stderr }`: how replies are delivered.
 * - `target() -> { terminal, agentStatus, blockedMenu }`: read at the moment of sending.
 * - `languages() -> { agent }`.
 * State: `mode` ("compose" | "preview"), `value` (the text box), `source` (what the user wrote,
 * kept while previewing), `busy`, `error` (`{ stage: "translate" | "send", reason }` or null),
 * and `revision`, which grows when the Composer itself replaces `value`.
 * `preview(sleep)` and `send(sleep)` take the calling task's `sleep(ms)`, for timeouts and the
 * pauses between delivery steps.
 */
export function createComposer({ translate, hc, target, languages }) {
  const state = { mode: "compose", value: "", source: "", busy: false, error: null, revision: 0 };

  function replace(value) {
    state.value = value;
    state.revision += 1;
  }

  function context() {
    const t = target?.() ?? {};
    return { terminal: t.terminal ?? null, agentStatus: t.agentStatus ?? null, blockedMenu: t.blockedMenu ?? null, languages: languages?.() ?? {} };
  }

  async function translated(request, sleep) {
    const result = await translate(request, sleep);
    if (result?.ok) return String(result.text ?? "");
    state.error = { stage: "translate", reason: result?.error ?? "unknown" };
    return null;
  }

  /** Runs `job` unless another one is in flight. */
  async function exclusive(job) {
    if (state.busy) return;
    state.busy = true;
    state.error = null;
    try {
      await job();
    } catch (error) {
      state.error = { stage: "send", reason: String(error?.message ?? error) };
    } finally {
      state.busy = false;
    }
  }

  return {
    state: () => ({ ...state }),

    /** The user typed: remember it, nothing else. */
    edit(value) {
      state.value = String(value ?? "");
    },

    /** Shows what would be sent, translated once, in the text box for editing. */
    preview(sleep = noSleep) {
      if (state.mode === "preview") return Promise.resolve();
      return exclusive(async () => {
        const source = state.value;
        if (!source.trim()) return;
        const request = replyTranslation(source, languages?.() ?? {});
        const text = request ? await translated(request, sleep) : source.trim();
        if (text === null) return;
        state.source = source;
        state.mode = "preview";
        replace(text);
      });
    },

    /** Leaves the preview, restoring what the user wrote. */
    back() {
      if (state.mode !== "preview" || state.busy) return;
      state.mode = "compose";
      state.error = null;
      replace(state.source);
      state.source = "";
    },

    /** Translates if needed, then delivers to the Target Terminal; clears the Composer on success. */
    send(sleep = noSleep) {
      return exclusive(async () => {
        const ctx = context();
        if (!ctx.terminal) {
          state.error = { stage: "send", reason: "no-target" };
          return;
        }
        const text = state.value;
        let plan = state.mode === "preview"
          ? planReply({ ...ctx, text: state.source, translation: text })
          : planReply({ ...ctx, text });
        if (plan.translate) {
          const translation = await translated(plan.translate, sleep);
          if (translation === null) return;
          plan = planReply({ ...ctx, text, translation });
        }
        if (!plan.steps.length) return;
        const result = await runReply(plan.steps, { hc, sleep });
        if (!result.ok) {
          state.error = { stage: "send", reason: result.error };
          return;
        }
        state.mode = "compose";
        state.source = "";
        replace("");
      });
    },
  };
}
