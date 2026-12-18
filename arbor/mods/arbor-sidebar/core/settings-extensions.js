// Pure GPUI-free owner of manifest-declared Settings Extensions (ADR 0017).
// Discovers optional `arborSettings` declarations from `${appHome()}/mods/*/mod.json`,
// resolves localized tab titles, sorts/deduplicates deterministically, and builds
// single-mod or composite `openOverlay` dialog specs for Arbor Settings.

export const SETTINGS_OVERLAY_KEY = "arbor-settings";
export const SETTINGS_DIALOG_WIDTH = 580;
export const SETTINGS_DIALOG_HEIGHT = 640;
// 44px header + 49px tab strip (8px top/bottom padding + 1px bottom border + 2px inner padding + 2px inner border + 26px tab pill).
export const SETTINGS_CHROME_HEIGHT = 93;
export const SETTINGS_EXTENSION_OVERLAY_MODE = "arbor-settings-tab";
export const DEFAULT_SETTINGS_TAB = "general";
// The Bars & Detectors composer is arbor-status's Settings Extension (ADR 0019). The retired
// built-in tab ids stay reserved, and the legacy commands that named them open this tab.
export const CANOPY_COMPOSER_EXTENSION_ID = "canopy-composer";
const LEGACY_CANOPY_TAB_IDS = new Set(["canopy", "bars"]);

const RESERVED_BUILTIN_TAB_IDS = new Set(["general", "canopy", "bars", "shortcuts"]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeNonEmptyString(value) {
  if (typeof value !== "string") return "";
  return value.trim();
}

function normalizeModName(raw) {
  const name = normalizeNonEmptyString(raw);
  if (!name || name.startsWith(".") || name.includes("/") || name.includes("\\")) return "";
  return name;
}

function normalizeTitlesMap(raw) {
  if (!isPlainObject(raw)) return {};
  const out = {};
  for (const [key, val] of Object.entries(raw)) {
    const cleanKey = normalizeNonEmptyString(key);
    const cleanVal = normalizeNonEmptyString(val);
    if (cleanKey && cleanVal) out[cleanKey] = cleanVal;
  }
  return out;
}

export function parseSettingsExtensionManifest(rawManifest, rawModName) {
  const modName = normalizeModName(rawModName);
  if (!modName) return null;

  let manifest = rawManifest;
  if (typeof rawManifest === "string") {
    try {
      manifest = JSON.parse(rawManifest);
    } catch {
      return null;
    }
  }
  if (!isPlainObject(manifest) || !isPlainObject(manifest.arborSettings)) return null;

  const block = manifest.arborSettings;
  const id = normalizeNonEmptyString(block.id);
  const title = normalizeNonEmptyString(block.title);
  if (!id || /\s/.test(id) || RESERVED_BUILTIN_TAB_IDS.has(id.toLowerCase())) return null;
  if (!title) return null;

  const order = typeof block.order === "number" && Number.isFinite(block.order) ? block.order : null;
  const titles = normalizeTitlesMap(block.titles);
  return { id, modName, title, order, titles };
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareSettingsExtensions(a, b) {
  const orderA = typeof a?.order === "number" && Number.isFinite(a.order) ? a.order : Number.POSITIVE_INFINITY;
  const orderB = typeof b?.order === "number" && Number.isFinite(b.order) ? b.order : Number.POSITIVE_INFINITY;
  if (orderA !== orderB) return orderA - orderB;

  const titleA = normalizeNonEmptyString(a?.title);
  const titleB = normalizeNonEmptyString(b?.title);
  const lowerDiff = compareStrings(titleA.toLowerCase(), titleB.toLowerCase());
  if (lowerDiff !== 0) return lowerDiff;
  const exactTitleDiff = compareStrings(titleA, titleB);
  if (exactTitleDiff !== 0) return exactTitleDiff;

  const idDiff = compareStrings(normalizeNonEmptyString(a?.id), normalizeNonEmptyString(b?.id));
  if (idDiff !== 0) return idDiff;

  return compareStrings(normalizeNonEmptyString(a?.modName), normalizeNonEmptyString(b?.modName));
}

export function normalizeSettingsExtensions(entries) {
  if (!Array.isArray(entries)) return [];
  const valid = [];
  for (const entry of entries) {
    if (!isPlainObject(entry)) continue;
    const modName = normalizeModName(entry.modName);
    const id = normalizeNonEmptyString(entry.id);
    const title = normalizeNonEmptyString(entry.title);
    if (!modName || !id || /\s/.test(id) || RESERVED_BUILTIN_TAB_IDS.has(id.toLowerCase()) || !title) continue;
    const order = typeof entry.order === "number" && Number.isFinite(entry.order) ? entry.order : null;
    valid.push({ id, modName, title, order, titles: normalizeTitlesMap(entry.titles) });
  }
  valid.sort(compareSettingsExtensions);

  const seenIds = new Set();
  const deduped = [];
  for (const item of valid) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    deduped.push(item);
  }
  return deduped;
}

function extractModNames(entries) {
  if (!Array.isArray(entries)) return [];
  const names = [];
  for (const entry of entries) {
    if (typeof entry === "string") {
      const modName = normalizeModName(entry);
      if (modName) names.push(modName);
      continue;
    }
    if (isPlainObject(entry)) {
      if (typeof entry.isDirectory === "function" && !entry.isDirectory()) continue;
      const modName = normalizeModName(entry.name);
      if (modName) names.push(modName);
    }
  }
  return [...new Set(names)].sort(compareStrings);
}

export async function discoverSettingsExtensions(host) {
  if (!host || typeof host.readdir !== "function" || typeof host.readTextFile !== "function") return [];
  const rawAppHome = typeof host.appHome === "function" ? host.appHome() : host.appHome;
  const appHome = normalizeNonEmptyString(rawAppHome).replace(/[\\/]+$/, "");
  if (!appHome) return [];

  const modsDir = `${appHome}/mods`;
  let entries;
  try {
    entries = await host.readdir(modsDir);
  } catch {
    return [];
  }

  const modNames = extractModNames(entries);
  if (modNames.length === 0) return [];

  const results = await Promise.all(
    modNames.map(async (modName) => {
      const manifestPath = `${modsDir}/${modName}/mod.json`;
      try {
        const raw = await host.readTextFile(manifestPath);
        if (typeof raw !== "string" || !raw.trim()) return null;
        return parseSettingsExtensionManifest(raw, modName);
      } catch {
        return null;
      }
    }),
  );

  return normalizeSettingsExtensions(results.filter(Boolean));
}

export function resolveSettingsExtensionTitle(extension, locale = "en") {
  if (!isPlainObject(extension)) return "";
  const titles = isPlainObject(extension.titles) ? extension.titles : null;
  const code = normalizeNonEmptyString(locale);
  if (titles && code) {
    const exact = normalizeNonEmptyString(titles[code]);
    if (exact) return exact;
    const dash = code.indexOf("-");
    if (dash > 0) {
      const base = normalizeNonEmptyString(titles[code.slice(0, dash)]);
      if (base) return base;
    }
  }
  return normalizeNonEmptyString(extension.title);
}

function sanitizeTabIdSegment(rawId) {
  return normalizeNonEmptyString(rawId).replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function buildSettingsTabItems({ builtinLabels = {}, extensions = [], locale = "en" } = {}) {
  const tabs = [
    {
      id: "arbor-settings-tab-general",
      key: "general",
      label: String(builtinLabels.general ?? ""),
      isExtension: false,
      extension: null,
    },
    {
      id: "arbor-settings-tab-shortcuts",
      key: "shortcuts",
      label: String(builtinLabels.shortcuts ?? ""),
      isExtension: false,
      extension: null,
    },
  ];

  for (const ext of normalizeSettingsExtensions(extensions)) {
    tabs.push({
      id: `arbor-settings-tab-ext-${sanitizeTabIdSegment(ext.id)}`,
      key: ext.id,
      label: resolveSettingsExtensionTitle(ext, locale),
      isExtension: true,
      extension: ext,
    });
  }

  return tabs;
}

export function findSettingsExtension(tabId, extensions = []) {
  const clean = normalizeNonEmptyString(tabId);
  if (!clean || RESERVED_BUILTIN_TAB_IDS.has(clean.toLowerCase())) return null;
  const list = normalizeSettingsExtensions(extensions);
  return list.find((ext) => ext.id === clean) ?? null;
}

export function resolveSettingsTab(rawTab, extensions = []) {
  if (LEGACY_CANOPY_TAB_IDS.has(rawTab)) {
    return findSettingsExtension(CANOPY_COMPOSER_EXTENSION_ID, extensions) ? CANOPY_COMPOSER_EXTENSION_ID : DEFAULT_SETTINGS_TAB;
  }
  if (rawTab === "shortcuts") return "shortcuts";
  if (rawTab === "general") return "general";
  const ext = findSettingsExtension(rawTab, extensions);
  return ext ? ext.id : DEFAULT_SETTINGS_TAB;
}

export function buildSettingsOverlaySpec({
  settingsTab = DEFAULT_SETTINGS_TAB,
  extensions = [],
  languageMenuOpen = false,
} = {}) {
  const normalizedExtensions = normalizeSettingsExtensions(extensions);
  const activeTab = resolveSettingsTab(settingsTab, normalizedExtensions);
  const activeExt = findSettingsExtension(activeTab, normalizedExtensions);

  if (!activeExt) {
    return {
      mod: "arbor-sidebar",
      kind: "dialog",
      key: SETTINGS_OVERLAY_KEY,
      width: SETTINGS_DIALOG_WIDTH,
      height: SETTINGS_DIALOG_HEIGHT,
      props: {
        overlayMode: "settings",
        settingsTab: activeTab,
        ...(languageMenuOpen ? { languageMenuOpen: true } : {}),
        ...(normalizedExtensions.length > 0 ? { settingsExtensions: normalizedExtensions } : {}),
      },
    };
  }

  return {
    kind: "dialog",
    key: SETTINGS_OVERLAY_KEY,
    width: SETTINGS_DIALOG_WIDTH,
    height: SETTINGS_DIALOG_HEIGHT,
    layout: {
      type: "column",
      background: "popover",
      resizable: false,
      children: [
        {
          id: "arbor-settings-chrome",
          type: "block",
          size: { px: SETTINGS_CHROME_HEIGHT },
          content: {
            mod: "arbor-sidebar",
            props: {
              overlayMode: "settings",
              chromeOnly: true,
              settingsTab: activeExt.id,
              settingsExtensions: normalizedExtensions,
            },
          },
        },
        {
          id: "arbor-settings-extension-body",
          type: "block",
          content: {
            mod: activeExt.modName,
            props: {
              embedded: true,
              overlayMode: SETTINGS_EXTENSION_OVERLAY_MODE,
            },
          },
        },
      ],
    },
  };
}

export function openSettingsOverlay(host, options = {}) {
  if (typeof host?.openOverlay !== "function") return null;
  const { replaceOverlayId = null, ...specOptions } = options ?? {};
  // Dialog overlays do not replace by `key` in Herdr (unlike `kind: "window"`),
  // so close the previous settings dialog first when switching between single-mod
  // built-in tabs and composite-layout extension tabs.
  if (replaceOverlayId && typeof host.closeOverlay === "function") {
    host.closeOverlay(replaceOverlayId);
  }
  return host.openOverlay(buildSettingsOverlaySpec(specOptions));
}
