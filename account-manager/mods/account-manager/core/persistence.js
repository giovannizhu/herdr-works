// Persisted panel state under ${appHome()}/data/herdr-works/account-manager/:
// settings (auto quota) and switch suggestion dismissals. Both stores read the
// file before any write (hydration-before-write) and write with a CAS guard,
// retrying once on conflict.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).

import {
  DISMISSALS_FILE,
  addDismissal,
  dismissalsReadable,
  parseDismissals,
  pruneDismissals,
  releaseDismissals,
  serializeDismissals,
} from "./switch-suggestion.js";

export const SETTINGS_SCHEMA_VERSION = 1;
export const DEFAULT_SETTINGS = Object.freeze({ version: SETTINGS_SCHEMA_VERSION, autoQuota: true });

// --- Paths & settings format --------------------------------------------------

export function settingsDir(appHome) {
  const clean = String(appHome ?? "").replace(/\/+$/, "");
  return `${clean}/data/herdr-works/account-manager`;
}

export function dismissalsPath(appHome) {
  return `${settingsDir(appHome)}/${DISMISSALS_FILE}`;
}

export function settingsPath(appHome) {
  return `${settingsDir(appHome)}/settings.json`;
}

export function parseSettings(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ...DEFAULT_SETTINGS };
  }
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_SETTINGS };
    return {
      version: SETTINGS_SCHEMA_VERSION,
      autoQuota: parsed.autoQuota !== false,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function serializeSettings(settings) {
  return `${JSON.stringify({ version: SETTINGS_SCHEMA_VERSION, autoQuota: settings.autoQuota !== false }, null, 2)}\n`;
}

function appHomeOf(host) {
  return typeof host?.appHome === "function" ? host.appHome() : "";
}

// --- Settings store -----------------------------------------------------------

export function createSettingsStore({ host, isClosed = () => false }) {
  let settings = { ...DEFAULT_SETTINGS };
  let hydrated = false;
  let casExpected = null;
  let userEditedAutoQuota = false;
  let hydrationPromise = null;

  async function hydrate() {
    if (hydrationPromise) return hydrationPromise;
    hydrationPromise = (async () => {
      const appHome = appHomeOf(host);
      if (!appHome || typeof host?.readTextFile !== "function") {
        hydrated = true;
        return settings;
      }
      try {
        const raw = await host.readTextFile(settingsPath(appHome));
        casExpected = raw ?? null;
        if (!userEditedAutoQuota) {
          settings = parseSettings(raw);
        }
      } catch {
        casExpected = null;
      } finally {
        hydrated = true;
      }
      return settings;
    })();
    return hydrationPromise;
  }

  async function persist() {
    // Hydration-before-write invariant: never clobber disk before initial read finishes.
    if (!hydrated) {
      await hydrate();
    }
    if (isClosed()) return false;
    const appHome = appHomeOf(host);
    if (!appHome || typeof host?.writeTextFile !== "function") return false;

    const dir = settingsDir(appHome);
    const path = settingsPath(appHome);
    const payload = serializeSettings(settings);

    if (typeof host.mkdir === "function") {
      await host.mkdir(dir, { recursive: true });
    }

    try {
      await host.writeTextFile(path, payload, casExpected);
      casExpected = payload;
      return true;
    } catch {
      // Single CAS conflict retry: re-read current disk snapshot and write again.
      try {
        const latest = typeof host.readTextFile === "function" ? await host.readTextFile(path) : null;
        casExpected = latest ?? null;
        await host.writeTextFile(path, payload, casExpected);
        casExpected = payload;
        return true;
      } catch {
        return false;
      }
    }
  }

  async function setAutoQuota(enabled) {
    userEditedAutoQuota = true;
    settings = { version: SETTINGS_SCHEMA_VERSION, autoQuota: Boolean(enabled) };
    await persist();
    return settings;
  }

  return {
    get: () => settings,
    hydrate,
    setAutoQuota,
  };
}

// --- Switch suggestion dismissals (persisted; read before any write) -----------

export function createDismissalsStore({ host, isClosed = () => false, now = () => Date.now() }) {
  let dismissals = [];
  let casExpected = null;
  let writable = true;
  let hydrationPromise = null;

  async function hydrate() {
    if (hydrationPromise) return hydrationPromise;
    hydrationPromise = (async () => {
      const appHome = appHomeOf(host);
      if (!appHome || typeof host?.readTextFile !== "function") return;
      try {
        const raw = await host.readTextFile(dismissalsPath(appHome));
        casExpected = raw ?? null;
        writable = dismissalsReadable(raw);
        dismissals = [...parseDismissals(raw), ...dismissals];
      } catch {
        casExpected = null;
      }
    })();
    return hydrationPromise;
  }

  async function persist() {
    await hydrate();
    if (isClosed() || !writable) return false;
    const appHome = appHomeOf(host);
    if (!appHome || typeof host?.writeTextFile !== "function") return false;
    const path = dismissalsPath(appHome);
    if (typeof host.mkdir === "function") await host.mkdir(settingsDir(appHome), { recursive: true });
    const write = async () => {
      const payload = serializeDismissals(dismissals);
      await host.writeTextFile(path, payload, casExpected);
      casExpected = payload;
    };
    try {
      await write();
      return true;
    } catch {
      // CAS conflict: another panel wrote too; keep both sets and retry once.
      try {
        const latest = typeof host.readTextFile === "function" ? await host.readTextFile(path) : null;
        casExpected = latest ?? null;
        if (!dismissalsReadable(latest)) {
          writable = false;
          return false;
        }
        const mine = dismissals;
        dismissals = pruneDismissals(parseDismissals(latest), now());
        for (const d of mine) {
          if (!dismissals.some((o) => JSON.stringify(o) === JSON.stringify(d))) dismissals.push(d);
        }
        await write();
        return true;
      } catch {
        return false;
      }
    }
  }

  // Drops dismissals the engine's latest suggestion for this Harness released.
  function release({ machine, harness, suggestion }) {
    const released = releaseDismissals(dismissals, { machine, harness, suggestion });
    if (released.length !== dismissals.length) {
      dismissals = released;
      void persist();
    }
  }

  function add({ machine, harness, suggestion }) {
    dismissals = addDismissal(dismissals, { machine, harness, suggestion, now: now() });
    return persist();
  }

  return {
    list: () => dismissals,
    hydrate,
    release,
    add,
  };
}
