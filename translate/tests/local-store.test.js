import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createLocalStore } from "../mods/translate/core/local-store.js";
import { normalizeSettings } from "../mods/translate/core/settings.js";

/** In-memory stand-ins for herdr.readTextFile / writeTextFile and fs.mkdir. */
function fakeIo(files = {}) {
  const disk = new Map(Object.entries(files));
  const writes = [];
  const dirs = [];
  return {
    disk,
    writes,
    dirs,
    io: {
      readTextFile: async (path, options) => {
        assert.equal(options?.on ?? null, null, "always read on this device");
        return disk.has(path) ? disk.get(path) : null;
      },
      writeTextFile: async (path, text, expected) => {
        const current = disk.has(path) ? disk.get(path) : null;
        if (current !== expected) throw new Error("stale snapshot");
        writes.push(path);
        disk.set(path, text);
        return null;
      },
      mkdir: async (path) => {
        dirs.push(path);
      },
    },
  };
}

const HOME = "/Users/alice/.config/herdr-app";
const DIR = `${HOME}/data/herdr-works/translate`;

describe("Local store: credentials", () => {
  it("saves a pasted v2 key only to secrets.json under data/herdr-works/translate", async () => {
    const { io, disk, writes } = fakeIo();
    const store = createLocalStore({ appHome: HOME, ...io });
    await store.saveCredentials({ provider: "v2", apiKey: "  pasted-key \n" });
    assert.deepEqual(writes, [`${DIR}/secrets.json`]);
    assert.deepEqual(JSON.parse(disk.get(`${DIR}/secrets.json`)), { provider: "v2", apiKey: "pasted-key" });
  });

  it("loads saved credentials, and none from a missing or broken file", async () => {
    const saved = fakeIo({ [`${DIR}/secrets.json`]: JSON.stringify({ provider: "v2", apiKey: "k" }) });
    assert.deepEqual(await createLocalStore({ appHome: HOME, ...saved.io }).loadCredentials(), { provider: "v2", apiKey: "k" });
    assert.equal(await createLocalStore({ appHome: HOME, ...fakeIo().io }).loadCredentials(), null);
    const broken = fakeIo({ [`${DIR}/secrets.json`]: "{nope" });
    assert.equal(await createLocalStore({ appHome: HOME, ...broken.io }).loadCredentials(), null);
  });

  it("replaces a key written by another copy of the mod instead of failing", async () => {
    const { io, disk } = fakeIo({ [`${DIR}/secrets.json`]: JSON.stringify({ provider: "v2", apiKey: "old" }) });
    const store = createLocalStore({ appHome: HOME, ...io });
    await store.saveCredentials({ provider: "v2", apiKey: "new" });
    assert.equal(JSON.parse(disk.get(`${DIR}/secrets.json`)).apiKey, "new");
  });

  it("refuses an empty key", async () => {
    const { io, writes } = fakeIo();
    await assert.rejects(createLocalStore({ appHome: HOME, ...io }).saveCredentials({ provider: "v2", apiKey: "  " }));
    assert.deepEqual(writes, []);
  });
});

describe("Local store: v3 credentials", () => {
  const secrets = (disk) => JSON.parse(disk.get(`${DIR}/secrets.json`));

  it("switches to v3 with a Project ID and keeps the saved v2 key for switching back", async () => {
    const { io, disk } = fakeIo({ [`${DIR}/secrets.json`]: JSON.stringify({ provider: "v2", apiKey: "k" }) });
    const store = createLocalStore({ appHome: HOME, ...io });
    await store.saveCredentials({ provider: "v3", projectId: " my-project-123 " });
    assert.deepEqual(secrets(disk), { provider: "v3", apiKey: "k", projectId: "my-project-123" });
    assert.deepEqual(await store.loadCredentials(), { provider: "v3", apiKey: "k", projectId: "my-project-123" });
    await store.saveCredentials({ provider: "v2" });
    assert.deepEqual(await store.loadCredentials(), { provider: "v2", apiKey: "k", projectId: "my-project-123" });
  });

  it("refuses a Project ID Google would not accept", async () => {
    const { io, writes } = fakeIo();
    const store = createLocalStore({ appHome: HOME, ...io });
    for (const bad of ["", "My Project", "../etc", "ab", "x".repeat(31)]) {
      await assert.rejects(store.saveCredentials({ provider: "v3", projectId: bad }));
    }
    assert.deepEqual(writes, []);
  });

  it("accepts a project number or a domain-scoped Project ID", async () => {
    const { io, disk } = fakeIo();
    const store = createLocalStore({ appHome: HOME, ...io });
    await store.saveCredentials({ provider: "v3", projectId: "123456789012" });
    assert.equal(secrets(disk).projectId, "123456789012");
    await store.saveCredentials({ provider: "v3", projectId: "example.com:my-project" });
    assert.equal(secrets(disk).projectId, "example.com:my-project");
  });

  it("loads v3 without a Project ID as not yet set up", async () => {
    const { io } = fakeIo({ [`${DIR}/secrets.json`]: JSON.stringify({ provider: "v3" }) });
    assert.deepEqual(await createLocalStore({ appHome: HOME, ...io }).loadCredentials(), { provider: "v3" });
  });
});

describe("Local store: cache file", () => {
  it("round-trips cache entries through cache.json", async () => {
    const { io, writes } = fakeIo();
    const store = createLocalStore({ appHome: HOME, ...io });
    await store.saveCache([["k1", "一"], ["k2", "二"]]);
    await store.saveCache([["k1", "一"]]);
    assert.deepEqual(writes, [`${DIR}/cache.json`, `${DIR}/cache.json`]);
    assert.deepEqual(await store.loadCache(), [["k1", "一"]]);
  });

  it("drops a cache saved before Line Structure, whose translations flowed every row break as a sentence break", async () => {
    const { io } = fakeIo({ [`${DIR}/cache.json`]: JSON.stringify({ version: 1, entries: [["k1", "有效期检查将秒数与\n毫秒"]] }) });
    assert.deepEqual(await createLocalStore({ appHome: HOME, ...io }).loadCache(), []);
  });

  it("loads an empty cache from a missing or broken file", async () => {
    assert.deepEqual(await createLocalStore({ appHome: HOME, ...fakeIo().io }).loadCache(), []);
    const broken = fakeIo({ [`${DIR}/cache.json`]: "[" });
    assert.deepEqual(await createLocalStore({ appHome: HOME, ...broken.io }).loadCache(), []);
  });
});

describe("Local store: settings", () => {
  it("saves settings to settings.json beside the other files and reads them back", async () => {
    const { io, disk, writes } = fakeIo();
    const store = createLocalStore({ appHome: HOME, ...io });
    const settings = { languages: { reading: "ja", agent: "en" }, protectedTerms: ["Loupe"], calibration: { arbor: 2 }, reopenOnRestart: true, softCap: 450000, manualOnly: false };
    await store.saveSettings(settings);
    assert.deepEqual(writes, [`${DIR}/settings.json`]);
    assert.deepEqual(JSON.parse(disk.get(`${DIR}/settings.json`)), settings);
    assert.deepEqual(await createLocalStore({ appHome: HOME, ...fakeIo(Object.fromEntries(disk)).io }).loadSettings(), settings);
  });

  it("reads the defaults from a missing or broken settings.json", async () => {
    const missing = await createLocalStore({ appHome: HOME, ...fakeIo().io }).loadSettings();
    assert.deepEqual(missing.languages, { reading: "zh-CN", agent: "en" });
    const broken = await createLocalStore({ appHome: HOME, ...fakeIo({ [`${DIR}/settings.json`]: "{nope" }).io }).loadSettings();
    assert.equal(broken.reopenOnRestart, false);
  });

  it("never writes a credential into settings.json", async () => {
    const { io, disk } = fakeIo();
    await createLocalStore({ appHome: HOME, ...io }).saveSettings({ ...normalizeSettings(null), apiKey: "leak" });
    assert.equal(disk.get(`${DIR}/settings.json`).includes("leak"), false);
  });
});
