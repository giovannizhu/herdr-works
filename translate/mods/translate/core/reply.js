// Replies from the Composer: which `hc` calls (and pauses) deliver what the user wrote to the
// Target Terminal, and whether it must be translated into the Agent Language first. GPUI-free;
// the caller runs the translation and hands `runReply` the platform's `hc` and a timer.

import { hasWords, isInLanguage } from "./language.js";

export const DEFAULT_AGENT_LANGUAGE = "en";
// After Esc turns a blocked menu down, the agent needs a moment before it takes a prompt.
export const REPLY_ESC_SETTLE_MS = 180;

const NOTHING = Object.freeze({ translate: null, steps: Object.freeze([]) });

/** Whether `text` goes to the agent as written: a /slash command, or no translatable words. */
function passesThrough(text, agentLang) {
  return text.startsWith("/") || !hasWords(text) || isInLanguage(text, agentLang);
}

/**
 * The send-direction translation `text` needs before it reaches the agent, or null when it goes
 * as written (Agent-Language text, a `/slash` command, no words).
 */
export function replyTranslation(text, languages = {}) {
  const written = String(text ?? "").trim();
  const agentLang = languages?.agent || DEFAULT_AGENT_LANGUAGE;
  if (!written || passesThrough(written, agentLang)) return null;
  return { text: written, direction: "send", targetLang: agentLang };
}

/** The menu choice a bare digit names, when the agent is blocked on a menu offering it. */
function menuChoice(text, blockedMenu) {
  if (!/^\d$/.test(text)) return null;
  const choices = Array.isArray(blockedMenu?.choices) ? blockedMenu.choices : [];
  return choices.some((choice, i) => String(choice?.key ?? i + 1) === text) ? text : null;
}

/**
 * `planReply({ text, terminal, agentStatus, blockedMenu?, languages?, translation?, choice? })`
 * -> `{ translate, steps }`.
 * - `choice`: a blocked-menu digit to send as a key press.
 * - Text in the Agent Language, a `/slash` command, or text with no words passes through.
 * - Other text first needs one translation: `translate` is the send-direction request, and
 *   `steps` is empty until the caller plans again with `translation` set.
 * - A blocked agent's menu is turned down first (`keys esc`, a pause, then `send --force`).
 * Steps are `{ hc: args }` or `{ wait: ms }`. `terminal` may be a remote `<machine>/tN` address.
 */
export function planReply({ text, terminal, agentStatus = null, blockedMenu = null, languages = {}, translation = null, choice = null } = {}) {
  const target = typeof terminal === "string" ? terminal.trim() : "";
  if (!target) return NOTHING;
  const digit = choice == null ? null : String(choice).trim();
  if (digit && /^\d$/.test(digit)) return { translate: null, steps: [{ hc: ["keys", target, digit] }] };
  const written = String(text ?? "").trim();
  if (!written) return NOTHING;
  const blocked = agentStatus === "blocked";
  const picked = blocked ? menuChoice(written, blockedMenu) : null;
  if (picked) return { translate: null, steps: [{ hc: ["keys", target, picked] }] };
  let body = written;
  if (typeof translation === "string") {
    body = translation.trim();
    if (!body) return NOTHING;
  } else {
    const request = replyTranslation(written, languages);
    if (request) return { translate: request, steps: [] };
  }
  if (!blocked) return { translate: null, steps: [{ hc: ["send", "--", target, body] }] };
  return {
    translate: null,
    steps: [
      { hc: ["keys", target, "esc"] },
      { wait: REPLY_ESC_SETTLE_MS },
      { hc: ["send", "--force", "--", target, body] },
    ],
  };
}

/**
 * Runs planned steps in order with `hc(args) -> { code, stderr }` and `sleep(ms)`. Stops at the
 * first failure: `{ ok: true }` or `{ ok: false, error }`.
 */
export async function runReply(steps, { hc, sleep }) {
  for (const step of Array.isArray(steps) ? steps : []) {
    if (Number.isFinite(step?.wait)) {
      await sleep(step.wait);
      continue;
    }
    if (!Array.isArray(step?.hc)) continue;
    let result;
    try {
      result = await hc(step.hc);
    } catch (error) {
      return { ok: false, error: String(error?.message ?? error) };
    }
    if (Number(result?.code ?? 0) !== 0) {
      const message = String(result?.stderr ?? "").trim() || `hc ${step.hc[0]} failed`;
      return { ok: false, error: message };
    }
  }
  return { ok: true };
}
