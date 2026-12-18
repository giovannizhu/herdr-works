// GPUI-free path and title helpers shared by the Agent Transcript Adapters, Session History and
// the sidebar's Workspace matching: one spelling of a folder path, its macOS `/private` twin, and
// the fuzzy comparison of a (possibly truncated) Session title.
// Mirrored byte-for-byte into arbor-sidebar, arbor-toast, arbor-pane and arbor-status
// (arbor/mirrors.json). Zero imports.

/** Forward slashes, no repeated or trailing slash; "" when empty. */
export function normalizePath(rawPath) {
  if (!rawPath || typeof rawPath !== "string") return "";
  let cleaned = rawPath.trim().replace(/\\/g, "/");
  if (!cleaned) return "";
  cleaned = cleaned.replace(/\/+/g, "/");
  if (cleaned.length > 1 && cleaned.endsWith("/")) cleaned = cleaned.slice(0, -1);
  return cleaned;
}

/** `rawPath` plus its macOS `/private` symlink twin (`/tmp`, `/var`). */
export function expandPathVariants(rawPath) {
  const norm = normalizePath(rawPath);
  if (!norm) return [];
  const variants = new Set([norm]);
  if (norm === "/tmp" || norm.startsWith("/tmp/")) variants.add(`/private${norm}`);
  else if (norm === "/private/tmp" || norm.startsWith("/private/tmp/")) variants.add(norm.slice("/private".length));
  else if (norm === "/var" || norm.startsWith("/var/")) variants.add(`/private${norm}`);
  else if (norm === "/private/var" || norm.startsWith("/private/var/")) variants.add(norm.slice("/private".length));
  return [...variants];
}

/** Whitespace folded to one line, cut to `maxLen` with an ellipsis; "" when empty. */
export function cleanTitleSnippet(raw, maxLen = 120) {
  if (typeof raw !== "string") return "";
  const collapsed = raw.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1).trimEnd()}…` : collapsed;
}

function normalizeTitleStem(rawTitle) {
  return String(rawTitle ?? "")
    .replace(/(?:…|\.{3})\s*$/u, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Same title, or one a truncated (>= 12 chars) prefix of the other, ignoring case and spacing. */
export function titlesMatchFuzzy(titleA, titleB) {
  const a = normalizeTitleStem(titleA);
  const b = normalizeTitleStem(titleB);
  if (!a || !b) return false;
  if (a === b) return true;
  const shorter = a.length <= b.length ? a : b;
  const longer = shorter === a ? b : a;
  return shorter.length >= 12 && longer.startsWith(shorter);
}
