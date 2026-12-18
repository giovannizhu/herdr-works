// Pure GPUI-free canonical Workspace Accent palette, cross-device identity, and
// last-write-wins override resolver (ADR 0006).
// Mirrored byte-for-byte across `arbor-sidebar`, `arbor-dock`, and `arbor-toast`
// (identical palette keys, hex values, FNV-1a hash, identity rules, and luminance check)
// so Workspace Accent squares match across Sidebar, Inbox, Narrow Rail, Focus Dock, and
// Toasts without cross-mod imports.

export const ACCENT_PALETTE_KEYS = Object.freeze([
  "indigo",
  "teal",
  "violet",
  "amber",
  "sky",
  "coral",
  "emerald",
  "rose",
]);

export const ACCENT_PALETTE = Object.freeze({
  indigo: Object.freeze({ dark: "#7c8cf8", light: "#4f5ee6", label: "Indigo" }),
  teal: Object.freeze({ dark: "#2cc5b3", light: "#168c7e", label: "Teal" }),
  violet: Object.freeze({ dark: "#a882fa", light: "#7c4dff", label: "Violet" }),
  amber: Object.freeze({ dark: "#e5a64b", light: "#b97714", label: "Amber" }),
  sky: Object.freeze({ dark: "#4daaf5", light: "#1f78c8", label: "Sky" }),
  coral: Object.freeze({ dark: "#f07c65", light: "#c94f38", label: "Coral" }),
  emerald: Object.freeze({ dark: "#4ac985", light: "#1e8e56", label: "Emerald" }),
  rose: Object.freeze({ dark: "#e875a3", light: "#be3e74", label: "Rose" }),
});

// Workspace Accent swatch corner (px): a soft square, outside the radius scale, so an accent
// never reads as a round status dot (ADR 0003). RADIUS.sm (4) on a 6-8px box clamps to a circle.
export const ACCENT_SWATCH_RADIUS = 2;

// The accent of a Session with no Workspace Accent to show, such as Arbor Peek without the Arbor
// sidebar: drawn in the theme's muted ink. Not a palette key, so nothing derives a color from it,
// and unlike a missing key (`null` / `undefined`, which derive one) it survives `a || b` fallbacks.
export const NEUTRAL_ACCENT_KEY = "neutral";

export function isValidAccentKey(key) {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(ACCENT_PALETTE, key);
}

export function normalizeAccentColor(raw) {
  return isValidAccentKey(raw) ? raw : null;
}

export function hashWorkspaceAccentKey(workspaceKey) {
  const str = String(workspaceKey ?? "");
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return ACCENT_PALETTE_KEYS[h % ACCENT_PALETTE_KEYS.length];
}

export function resolveWorkspaceAccentKey(workspaceKey, explicitAccentColor = null) {
  return isValidAccentKey(explicitAccentColor)
    ? explicitAccentColor
    : hashWorkspaceAccentKey(workspaceKey);
}

// ---------------------------------------------------------------------------
// Canonical identity: normalized Git `origin` first, `~`-relative path second.
// ---------------------------------------------------------------------------

/**
 * Normalize a Git remote URL into lowercase `host/owner/repo`, dropping scheme,
 * credentials, port, trailing `.git` and slashes. SCP-style `user@host:owner/repo`
 * maps to the same form. Local paths and `file://` remotes return null.
 */
export function normalizeGitRemoteUrl(rawUrl) {
  const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!url) return null;
  let host = "";
  let path = "";
  const schemeMatch = url.match(/^([a-z][a-z0-9+.-]*):\/\/(.*)$/i);
  if (schemeMatch) {
    if (schemeMatch[1].toLowerCase() === "file") return null;
    const rest = schemeMatch[2];
    const slash = rest.indexOf("/");
    const authority = slash >= 0 ? rest.slice(0, slash) : rest;
    path = slash >= 0 ? rest.slice(slash + 1) : "";
    host = authority.slice(authority.lastIndexOf("@") + 1);
    host = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.replace(/:\d*$/, "");
  } else {
    const scp = url.match(/^(?:[^@/\\]+@)?([^:/\\]+):(.+)$/);
    if (!scp || /^[A-Za-z]$/.test(scp[1])) return null;
    host = scp[1];
    path = scp[2];
  }
  path = path
    .replace(/\\/g, "/")
    .replace(/^[/~]+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "")
    .replace(/\/{2,}/g, "/");
  host = host.trim().toLowerCase();
  if (!host || !path) return null;
  return `${host}/${path}`.toLowerCase();
}

function cleanIdentityPath(rawPath) {
  let p = String(rawPath ?? "").trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return p;
}

/**
 * `~`-abbreviated, machine-free folder identity (`path:~/Projects/app`). Strips a
 * `local:` / `<machine>:` alias prefix and any `$HOME` prefix (the given home, or the
 * conventional `/Users/<name>`, `/home/<name>`, `/root`, `C:/Users/<name>` homes) so
 * the same `$HOME`-relative folder hashes identically on every host.
 */
export function canonicalPathIdentity(folder, home = "") {
  let p = cleanIdentityPath(folder);
  const alias = p.match(/^([^/:~\s]{2,}):(?=[/~])/);
  if (alias) p = p.slice(alias[0].length);
  if (!p || p === "~/") p = "~";
  const normHome = cleanIdentityPath(home);
  if (normHome && normHome !== "/" && normHome !== "~") {
    if (p === normHome) p = "~";
    else if (p.startsWith(`${normHome}/`)) p = `~${p.slice(normHome.length)}`;
  }
  if (!p.startsWith("~")) {
    p = p.replace(/^(?:\/Users\/[^/]+|\/home\/[^/]+|\/root|[A-Za-z]:\/Users\/[^/]+)(?=\/|$)/i, "~");
  }
  return `path:${p}`;
}

/** Canonical cross-device identity: normalized `origin` remote, else machine-free path. */
export function canonicalAccentIdentity({ originUrl = null, folder = "", home = "" } = {}) {
  return normalizeGitRemoteUrl(originUrl) ?? canonicalPathIdentity(folder, home);
}

// ---------------------------------------------------------------------------
// Last-write-wins manual overrides: `{ color: AccentPaletteKey | null, updatedAt }`.
// `color: null` is an explicit `Auto` tombstone.
// ---------------------------------------------------------------------------

export const WORKSPACE_COLORS_SETTING_KEY = "herdr-works.arbor.workspaceColors";

export function normalizeColorOverride(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const updatedAt = Number(raw.updatedAt);
  if (!Number.isFinite(updatedAt) || updatedAt < 0) return null;
  if (raw.color !== null && !isValidAccentKey(raw.color)) return null;
  return { color: raw.color, updatedAt };
}

/** The winning record of two (highest `updatedAt`; ties keep the larger color key). */
export function pickLatestOverride(a, b) {
  const x = normalizeColorOverride(a);
  const y = normalizeColorOverride(b);
  if (!x) return y;
  if (!y) return x;
  if (y.updatedAt !== x.updatedAt) return y.updatedAt > x.updatedAt ? y : x;
  return String(y.color ?? "") > String(x.color ?? "") ? y : x;
}

export function normalizeColorOverrideMap(raw) {
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [identity, record] of Object.entries(raw)) {
    const norm = normalizeColorOverride(record);
    if (identity && norm) out[identity] = norm;
  }
  return out;
}

/** Merge override maps per identity with last-write-wins. */
export function mergeColorOverrideMaps(...maps) {
  const out = {};
  for (const map of maps) {
    for (const [identity, record] of Object.entries(normalizeColorOverrideMap(map))) {
      out[identity] = pickLatestOverride(out[identity], record);
    }
  }
  return out;
}

/**
 * Resolve an identity's accent: a winning override record decides (a `null` tombstone
 * means Auto); a legacy per-workspace color applies only when no record exists.
 */
export function resolveIdentityAccent(identity, overrides = null, legacyColor = null) {
  const record = normalizeColorOverride(overrides?.[identity]);
  const color = record ? record.color : normalizeAccentColor(legacyColor);
  return {
    identity,
    accentKey: resolveWorkspaceAccentKey(identity, color),
    accentCustom: Boolean(color),
    color: color ?? null,
  };
}

/** Shared key where the sidebar mirrors each remote machine's learned `$HOME`. */
export const MACHINE_HOMES_SHARED_KEY = "herdr-works.arbor.machineHomes";

/**
 * The one identity-home rule (sidebar, dock, toast): a local Workspace uses the local
 * `$HOME`; a remote one uses the `$HOME` the sidebar learned for that machine
 * (`herdr-works.arbor.machineHomes`), else "" (conventional home prefixes only).
 */
export function accentIdentityHome(machine, localHome = "", machineHomes = null) {
  if (!machine) return typeof localHome === "string" ? localHome : "";
  const home = machineHomes && typeof machineHomes === "object" ? machineHomes[machine] : null;
  return typeof home === "string" ? home : "";
}

/**
 * True when a remote entry's path identity is not settled yet: no persisted
 * `accentIdentity`, the host's `$HOME` is unknown, and the folder is not under a
 * conventional home. Records must never be keyed by such an identity.
 */
export function isUnresolvedRemoteIdentity(entry, home = "") {
  if (!entry?.machine || entry.accentIdentity || home) return false;
  return !canonicalPathIdentity(entry.folder ?? entry.key ?? "", "").startsWith("path:~");
}

/** Resolve a registry entry (`accentIdentity` persisted by the sidebar, else its path). */
export function resolveRegistryEntryAccent(entry, overrides = null, home = "") {
  const identity =
    (typeof entry?.accentIdentity === "string" && entry.accentIdentity) ||
    canonicalPathIdentity(entry?.folder ?? entry?.key ?? "", home);
  return resolveIdentityAccent(identity, overrides, entry?.accentColor ?? null);
}

function parseHexRgb(hex) {
  if (typeof hex !== "string") return null;
  const trimmed = hex.trim();
  if (!trimmed.startsWith("#")) return null;
  const body = trimmed.slice(1);
  if (body.length === 3 || body.length === 4) {
    const r = Number.parseInt(body[0] + body[0], 16);
    const g = Number.parseInt(body[1] + body[1], 16);
    const b = Number.parseInt(body[2] + body[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
    return null;
  }
  if (body.length >= 6) {
    const r = Number.parseInt(body.slice(0, 2), 16);
    const g = Number.parseInt(body.slice(2, 4), 16);
    const b = Number.parseInt(body.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  return null;
}

export function isLightTheme(themeObj) {
  const bg = themeObj?.chrome || themeObj?.background || "#18181b";
  const rgb = parseHexRgb(bg);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return 0.299 * r + 0.587 * g + 0.114 * b > 140;
}

export function resolveAccentHex(accentKey, themeObj) {
  if (accentKey === NEUTRAL_ACCENT_KEY && themeObj?.muted) return themeObj.muted;
  const entry = isValidAccentKey(accentKey)
    ? ACCENT_PALETTE[accentKey]
    : ACCENT_PALETTE[ACCENT_PALETTE_KEYS[0]];
  return isLightTheme(themeObj) ? entry.light : entry.dark;
}

export function resolveAccentSpineHex(accentKey, themeObj) {
  return `${resolveAccentHex(accentKey, themeObj)}${isLightTheme(themeObj) ? "66" : "4d"}`;
}
