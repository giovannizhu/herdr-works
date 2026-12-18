// The piece's files on this device: credentials in secrets.json, the translation cache in
// cache.json, this month's billed characters in usage.json, and the user's settings in settings.json, all under `${appHome()}/data/herdr-works/translate/`. Always read and written
// locally, even for a remote terminal, so a key never leaves this device. GPUI-free: the file
// calls are injected (herdr.readTextFile / writeTextFile and fs.mkdir in the mod).

import { normalizeSettings } from "./settings.js";

// Version 2: keys keep Line Structure. A version 1 cache keyed every row break as a space and
// holds translations of row fragments, so it is dropped rather than shown.
const CACHE_VERSION = 2;

/**
 * A Google Cloud Project ID (6-30 lowercase letters, digits, hyphens; starts with a letter),
 * optionally domain-scoped ("example.com:my-project"), or a numeric project number.
 */
export function isProjectId(value) {
  const id = String(value ?? "");
  return /^\d{6,20}$/.test(id) || /^(?:[a-z0-9][a-z0-9.-]*[a-z0-9]:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(id);
}

function credentialsOf(json) {
  if (!json || typeof json !== "object") return null;
  const provider = json.provider === "v3" ? "v3" : "v2";
  const apiKey = typeof json.apiKey === "string" ? json.apiKey.trim() : "";
  const projectId = typeof json.projectId === "string" && isProjectId(json.projectId.trim()) ? json.projectId.trim() : "";
  if (provider === "v2" && !apiKey && !projectId) return null;
  const credentials = { provider };
  if (apiKey) credentials.apiKey = apiKey;
  if (projectId) credentials.projectId = projectId;
  return credentials;
}

/**
 * `createLocalStore({ appHome, readTextFile, writeTextFile, mkdir })`
 * - `writeTextFile(path, text, expected)` only writes when the file still holds `expected`.
 */
export function createLocalStore({ appHome, readTextFile, writeTextFile, mkdir }) {
  const dir = `${String(appHome).replace(/\/+$/, "")}/data/herdr-works/translate`;
  const paths = { secrets: `${dir}/secrets.json`, cache: `${dir}/cache.json`, settings: `${dir}/settings.json`, usage: `${dir}/usage.json` };
  // The text each file held when last read or written, for writeTextFile's stale check.
  const known = new Map();

  async function read(path) {
    const text = await readTextFile(path, { on: null });
    known.set(path, text ?? null);
    return text ?? null;
  }

  async function readJson(path) {
    try {
      const text = await read(path);
      return text == null ? null : JSON.parse(text);
    } catch {
      return null;
    }
  }

  async function write(path, text) {
    await mkdir(dir, { recursive: true });
    if (!known.has(path)) await read(path);
    try {
      await writeTextFile(path, text, known.get(path));
    } catch {
      // Another copy of the mod wrote it since: the newest save wins.
      await read(path);
      await writeTextFile(path, text, known.get(path));
    }
    known.set(path, text);
  }

  return {
    dir,
    paths,
    /**
     * `{ provider, apiKey?, projectId? }`: the chosen provider ("v2" or "v3") plus whatever is
     * saved for each, so switching back keeps the other's credentials. Null when none is saved.
     */
    async loadCredentials() {
      return credentialsOf(await readJson(paths.secrets));
    },
    /**
     * Merges `{ provider?, apiKey?, projectId? }` into secrets.json. A field that is passed must
     * be valid (a non-empty key, a Project ID Google accepts); `{ provider }` alone switches.
     */
    async saveCredentials(patch) {
      const next = { ...((await this.loadCredentials()) ?? {}) };
      if (patch?.provider === "v2" || patch?.provider === "v3") next.provider = patch.provider;
      if (patch && "apiKey" in patch) {
        const key = String(patch.apiKey ?? "").trim();
        if (!key) throw new Error("An API key is required.");
        next.apiKey = key;
      }
      if (patch && "projectId" in patch) {
        const id = String(patch.projectId ?? "").trim();
        if (!isProjectId(id)) throw new Error("That is not a Google Cloud Project ID.");
        next.projectId = id;
      }
      const saved = { provider: next.provider ?? "v2" };
      if (next.apiKey) saved.apiKey = next.apiKey;
      if (next.projectId) saved.projectId = next.projectId;
      await write(paths.secrets, `${JSON.stringify(saved, null, 2)}\n`);
    },
    /** Cache entries as `[[key, text]]`, oldest first; none from an older cache version. */
    async loadCache() {
      const json = await readJson(paths.cache);
      return json?.version === CACHE_VERSION && Array.isArray(json?.entries) ? json.entries : [];
    },
    async saveCache(entries) {
      await write(paths.cache, JSON.stringify({ version: CACHE_VERSION, entries }));
    },
    /** The saved `{ month, billed }`, or null when none is saved. */
    async loadUsage() {
      const json = await readJson(paths.usage);
      return json && typeof json.month === "string" && Number.isFinite(json.billed) ? { month: json.month, billed: json.billed } : null;
    },
    async saveUsage({ month, billed }) {
      await write(paths.usage, `${JSON.stringify({ month, billed })}\n`);
    },
    /** The saved settings, normalized; the defaults when none are saved. */
    async loadSettings() {
      return normalizeSettings(await readJson(paths.settings));
    },
    /** Writes only the known settings fields, so nothing else (a key) can slip in. */
    async saveSettings(settings) {
      await write(paths.settings, `${JSON.stringify(normalizeSettings(settings), null, 2)}\n`);
    },
  };
}
