// GPUI-free domain presentation helpers and localized display names (ADR 0006).
// The English catalogs in capabilities.js / codex-items.js / schema.js stay the
// canonical data; these helpers resolve translated labels, semantic tones,
// Split Divider formatting, and shell-escaped login commands without GPUI imports.

import { createTranslator } from "./i18n.js";

const EN_TR = createTranslator("en");

export const ADOPTION_STATES = Object.freeze([
  "default",
  "managed",
  "external",
  "conflict",
  "error",
]);

const ADOPTION_STATE_SET = new Set(ADOPTION_STATES);

function resolveTr(tr) {
  return typeof tr === "function" ? tr : EN_TR;
}

function slug(raw) {
  return String(raw ?? "")
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function segmentCategoryKey(category) {
  return `segment.category.${slug(category)}`;
}

export function codexCategoryKey(category) {
  return `codexItem.category.${slug(category)}`;
}

export function segmentLabel(tr, type) {
  return tr(`segment.${type}.label`);
}

export function segmentShortLabel(tr, type) {
  return tr(`segment.${type}.short`);
}

export function segmentDescription(tr, type) {
  return tr(`segment.${type}.description`);
}

export function segmentCategoryLabel(tr, category) {
  return tr(segmentCategoryKey(category));
}

export function codexItemLabel(tr, id) {
  return tr(`codexItem.${id}.label`);
}

export function codexItemDescription(tr, id) {
  return tr(`codexItem.${id}.description`);
}

export function codexCategoryLabel(tr, category) {
  return tr(codexCategoryKey(category));
}

export function presetLabel(tr, id) {
  return tr(`preset.${id}.label`);
}

export function presetDescription(tr, id) {
  return tr(`preset.${id}.description`);
}

// "Shared" is UI vocabulary; Target names are product names and stay as-is.
export function targetTabLabel(tr, id, fallbackLabel) {
  return id === "shared" ? tr("common.shared") : fallbackLabel || id;
}

// Mock scenario names are UI vocabulary; the scenario payloads stay English sample data.
export function scenarioLabel(tr, scenario) {
  return scenario?.id ? tr(`scenario.${scenario.id}.label`) : "";
}

export function scenarioShortLabel(tr, scenario) {
  return scenario?.id ? tr(`scenario.${scenario.id}.short`) : "";
}

// Semantic tone for Adoption State (kept GPUI-free; views map tones to ANSI/neutral tokens).
export function adoptionStateTone(state) {
  if (state === "managed") return "ok";
  if (state === "external" || state === "conflict") return "warn";
  if (state === "error") return "error";
  return "neutral";
}

export function adoptionStateLabel(tr, state) {
  const t = resolveTr(tr);
  const key = ADOPTION_STATE_SET.has(state) ? state : "default";
  return t(`adoption.state.${key}`);
}

export function adoptionStateDescription(tr, state, targetLabel) {
  const t = resolveTr(tr);
  const label = targetLabel || t("common.target");
  const key = ADOPTION_STATE_SET.has(state) ? state : "default";
  return t(`adoption.describe.${key}`, { target: label });
}

// Shared steady-state host tone (reused by both workbench chrome and Settings Entry).
export function machineStateTone(state, isLocal = false) {
  if (isLocal) return "muted";
  if (state === "connected" || state === "ready") return "ok";
  if (state === "loading" || state === "needs_login") return "warn";
  return "error";
}

export function machineStateLabel(tr, state, isLocal = false) {
  const t = resolveTr(tr);
  if (isLocal) return t("machine.state.local");
  if (state === "connected" || state === "ready") return t("machine.state.connected");
  if (state === "loading") return t("machine.state.connecting");
  if (state === "needs_login") return t("machine.state.needsLogin");
  return t("machine.state.unreachable");
}

export function splitDividerGlyph(style, customChar = "─") {
  if (style === "rule") return "─";
  if (style === "dotted") return "·";
  if (style === "dashed") return "┄";
  if (style === "bar") return "│";
  if (style === "custom") return Array.from(String(customChar || "─")).slice(0, 2).join("") || "─";
  return "␣";
}

export function splitDividerLabel(tr, style) {
  const t = resolveTr(tr);
  if (style === "rule") return t("divider.rule", { glyph: "─" });
  if (style === "dotted") return t("divider.dotted", { glyph: "·" });
  if (style === "dashed") return t("divider.dashed", { glyph: "┄" });
  if (style === "bar") return t("divider.bar", { glyph: "│" });
  if (style === "custom") return t("divider.custom");
  return t("divider.space");
}

export function splitDividerSummary(tr, style, customChar = "─") {
  const t = resolveTr(tr);
  if (style === "custom") {
    return t("divider.customWithGlyph", { glyph: splitDividerGlyph("custom", customChar) });
  }
  return splitDividerLabel(t, style);
}

export function formatMachineLoginCommand(machineName) {
  const raw = String(machineName || "remote");
  const arg = /^[A-Za-z0-9._-]+$/.test(raw) ? raw : `'${raw.replace(/'/g, "'\\''")}'`;
  return `hc machine login ${arg}`;
}
