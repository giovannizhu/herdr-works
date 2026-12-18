// Quota Snapshot source constants and cross-source wire sanitization (pure, GPUI-free).
//
// Every reading carries a `source`: "anthropic-oauth" (a Claude subscription,
// read by herdr-accounts from Anthropic), "antigravity-cli" (grouped model
// pools from official `agy usage --json`), "magpie" (the provider behind a
// Magpie Link's main model, read from Magpie's quota command), or "none" (a
// kind with no quota source). Link quota card projection lives in
// `core/magpie-link.js`.

export const QUOTA_SOURCE_ANTHROPIC = "anthropic-oauth";
export const QUOTA_SOURCE_ANTIGRAVITY_CLI = "antigravity-cli";
export const QUOTA_SOURCE_MAGPIE = "magpie";
export const QUOTA_SOURCE_NONE = "none";

const SOURCES = new Set([
  QUOTA_SOURCE_ANTHROPIC,
  QUOTA_SOURCE_ANTIGRAVITY_CLI,
  QUOTA_SOURCE_MAGPIE,
  QUOTA_SOURCE_NONE,
]);

function sanitizeProvider(raw) {
  if (!raw || typeof raw !== "object" || !raw.id) return null;
  return { id: String(raw.id), name: String(raw.name ?? ""), kind: String(raw.kind ?? "") };
}

function sanitizeBalance(raw) {
  if (!raw || typeof raw !== "object" || !raw.display) return null;
  const amount = typeof raw.amount === "number" && Number.isFinite(raw.amount) ? raw.amount : null;
  return { display: String(raw.display), amount, currency: amount === null ? "" : String(raw.currency ?? "") };
}

// Source fields of one reading. A reading from an older binary has no source:
// it can only be an Anthropic subscription reading.
export function sanitizeReadingSource(raw) {
  const source = SOURCES.has(raw?.source) ? raw.source : QUOTA_SOURCE_ANTHROPIC;
  return { source, provider: sanitizeProvider(raw?.provider), balance: sanitizeBalance(raw?.balance) };
}
