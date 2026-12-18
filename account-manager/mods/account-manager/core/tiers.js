// The model tiers a Harness launch can map, in display order. One list for
// every Account kind that maps tiers: Magpie Link cards (`label`, the tier
// name) and the API Endpoint form and argv (`fieldLabel`, `placeholder`, and
// the `endpoint create|edit` `flag`). A kind that shows fewer tiers filters
// this list rather than keeping its own.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).

import { createTranslator, msg } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");

export const TIERS = Object.freeze([
  Object.freeze({ key: "main", label: "Main", flag: "--model", fieldLabel: "Main model", placeholder: "model id (optional)" }),
  Object.freeze({ key: "opus", label: "Opus", flag: "--opus", fieldLabel: "Opus tier", placeholder: "model id for opus" }),
  Object.freeze({ key: "sonnet", label: "Sonnet", flag: "--sonnet", fieldLabel: "Sonnet tier", placeholder: "model id for sonnet" }),
  Object.freeze({ key: "haiku", label: "Haiku", flag: "--haiku", fieldLabel: "Haiku tier", placeholder: "model id for haiku" }),
  Object.freeze({ key: "fable", label: "Fable", flag: "--fable", fieldLabel: "Fable tier", placeholder: "model id for fable" }),
  Object.freeze({
    key: "subagent",
    label: "Subagent",
    flag: "--subagent",
    fieldLabel: "Subagents",
    placeholder: "model id for subagents",
  }),
]);

const BY_KEY = new Map(TIERS.map((tier) => [tier.key, tier]));

export function isTierKey(key) {
  return BY_KEY.has(key);
}

// The tier name ("Opus"), or the key itself when it names no tier.
export function tierLabel(key, tr = DEFAULT_TR) {
  return isTierKey(key) ? tr(`tier.${key}.label`) : key;
}

// The form field label ("Opus tier"), or the key itself when it names no tier.
export function tierFieldLabel(key, tr = DEFAULT_TR) {
  return isTierKey(key) ? tr(`tier.${key}.fieldLabel`) : key;
}

// The form placeholder ("model id for opus"), or "" when it names no tier.
export function tierPlaceholder(key, tr = DEFAULT_TR) {
  return isTierKey(key) ? tr(`tier.${key}.placeholder`) : "";
}

// Message descriptor for a tier label, or the key itself when it names no tier.
export function tierLabelMsg(key) {
  return isTierKey(key) ? msg(`tier.${key}.label`) : key;
}
