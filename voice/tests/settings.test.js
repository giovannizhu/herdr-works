import test from "node:test";
import assert from "node:assert/strict";

import { createSettingsController } from "../mods/voice/core/settings.js";
import { localizeMessage } from "../mods/voice/core/i18n.js";

// Herdr's own default for ⇧⌘D, the person's voice.toggle and a terminal-only binding.
const KEYS_FILE = `{
  "global": { "cmd-shift-d": "pane.split:down", "cmd-shift-space": "voice.toggle" },
  "terminal": { "cmd-shift-k": "send:x" }
}
`;

// keys() as Herdr reports it for a keys.json text.
function liveKeys(text) {
  let file;
  try {
    file = JSON.parse(text ?? "null");
  } catch {
    return [];
  }
  return Object.entries(file ?? {}).flatMap(([section, bindings]) =>
    Object.entries(bindings).map(([keys, action]) => ({ section, keys, action })),
  );
}

const SETTINGS = "/app/data/herdr-works/voice/settings.json";
const KEYS = "/app/keys.json";

// A settings world: files with compare-and-swap writes (as writeTextFile has), keys() that
// follows keys.json live (as Herdr applies it), shared state, the Engine and the model files.
function createSettingsWorld({ files = {}, languages = ["en-US"], installed = true, engineRunning = false } = {}) {
  const disk = new Map(Object.entries({ [KEYS]: KEYS_FILE, ...files }).filter(([, text]) => text !== null));
  const shared = new Map();
  const world = { engineRunning, installed, stops: 0 };
  const host = {
    paths: { settings: SETTINGS, keys: KEYS },
    readText: async (path) => disk.get(path) ?? null,
    async writeText(path, text, expected) {
      if ((disk.get(path) ?? null) !== expected) throw new Error("stale snapshot");
      disk.set(path, text);
    },
    keys: () => liveKeys(disk.get(KEYS)),
    store: {
      get: (key) => (shared.has(key) ? structuredClone(shared.get(key)) : null),
      set: (key, value) => shared.set(key, structuredClone(value)),
    },
    languages: async () => [...languages],
    engine: {
      running: async () => world.engineRunning,
      async stop() {
        world.engineRunning = false;
        world.stops += 1;
      },
    },
    notify: () => {},
    setup: {
      inspect: async () => ({ brew: true, whisper: true, ffmpeg: true, vad: true, model: world.installed, selected: "large-v3-turbo-q5_0" }),
      run: async () => {},
    },
    models: {
      downloaded: async () => (world.installed ? ["large-v3-turbo-q5_0"] : []),
      async remove() {
        // The real host deletes the files; a running Engine would keep the space held.
        world.freed = !world.engineRunning;
        world.installed = false;
      },
    },
  };
  return {
    host,
    world,
    file: (path) => disk.get(path) ?? null,
    keysJson: () => JSON.parse(disk.get(KEYS)),
    shared: (key) => shared.get(key),
    editKeys(text) {
      disk.set(KEYS, text);
    },
  };
}

async function open(options) {
  const env = createSettingsWorld(options);
  const settings = createSettingsController({ host: env.host });
  await settings.load();
  return { ...env, settings };
}

const en = (message) => localizeMessage("en", message);

test("the shortcut row shows the current voice.toggle binding", async () => {
  const { settings } = await open();
  assert.equal(settings.snapshot().shortcut, "⇧⌘Space");
});

test("a recorded shortcut replaces the global voice.toggle binding and keeps every other one", async () => {
  const { settings, keysJson } = await open();

  const result = await settings.recordShortcut("cmd-alt-v");

  assert.equal(result.ok, true);
  assert.deepEqual(keysJson(), {
    global: { "cmd-shift-d": "pane.split:down", "cmd-alt-v": "voice.toggle" },
    terminal: { "cmd-shift-k": "send:x" },
  });
  assert.equal(settings.snapshot().shortcut, "⌥⌘V");
  assert.equal(settings.snapshot().shortcutError, null);
});

test("a combination another binding uses is refused with that binding as the reason", async () => {
  const { settings, keysJson } = await open();

  const result = await settings.recordShortcut("cmd-shift-d");

  assert.equal(result.ok, false);
  assert.equal(en(settings.snapshot().shortcutError), "⇧⌘D is already used by pane.split:down (global).");
  assert.equal(keysJson().global["cmd-shift-space"], "voice.toggle");
});

test("the conflict check covers every section, since a terminal binding wins over global", async () => {
  const { settings } = await open();
  await settings.recordShortcut("shift-cmd-k");
  assert.equal(en(settings.snapshot().shortcutError), "⇧⌘K is already used by send:x (terminal).");
});

test("Option+letter and a bare Control+letter are refused: they type or belong to programs", async () => {
  const { settings } = await open();
  await settings.recordShortcut("alt-v");
  assert.equal(en(settings.snapshot().shortcutError), "⌥V types a character on a Mac keyboard. Add ⌘ or ⌃.");
  await settings.recordShortcut("alt-shift-2");
  assert.equal(en(settings.snapshot().shortcutError), "⌥⇧2 types a character on a Mac keyboard. Add ⌘ or ⌃.");
  await settings.recordShortcut("ctrl-r");
  assert.equal(en(settings.snapshot().shortcutError), "⌃R belongs to programs in the terminal. Add ⌘ or ⌥.");
  await settings.recordShortcut("v");
  assert.equal(en(settings.snapshot().shortcutError), "Use at least one of ⌘, ⌃ or ⌥.");
  await settings.recordShortcut("shift-v");
  assert.equal(en(settings.snapshot().shortcutError), "Use at least one of ⌘, ⌃ or ⌥.");
  assert.equal(settings.snapshot().shortcut, "⇧⌘Space");
});

test("a keys.json Voice cannot read is left alone and says why", async () => {
  const { settings, file } = await open({ files: { [KEYS]: "{ // mine\n}" } });
  const result = await settings.recordShortcut("cmd-alt-v");
  assert.equal(result.ok, false);
  assert.equal(en(settings.snapshot().shortcutError), "keys.json is not plain JSON. Edit it by hand.");
  assert.equal(file(KEYS), "{ // mine\n}");
});

test("a missing keys.json is not created (Herdr's default shortcuts would be lost)", async () => {
  const { settings, file } = await open({ files: { [KEYS]: null } });
  await settings.recordShortcut("cmd-alt-v");
  assert.equal(en(settings.snapshot().shortcutError), "keys.json was not found. Open Herdr's key settings once, then try again.");
  assert.equal(file(KEYS), null);
});

test("an edit made to keys.json meanwhile is kept: Voice reads the file again and retries", async () => {
  const env = createSettingsWorld();
  const settings = createSettingsController({ host: env.host });
  await settings.load();
  const writeText = env.host.writeText;
  let raced = false;
  env.host.writeText = async (path, text, expected) => {
    if (!raced) {
      raced = true;
      env.editKeys(KEYS_FILE.replace('"terminal": {', '"terminal": { "cmd-e": "editor.open",'));
    }
    return writeText(path, text, expected);
  };

  assert.equal((await settings.recordShortcut("cmd-alt-v")).ok, true);
  assert.equal(env.keysJson().terminal["cmd-e"], "editor.open");
  assert.equal(env.keysJson().global["cmd-alt-v"], "voice.toggle");
});

test("with no binding yet, a recorded shortcut is added to global and Voice stops offering its default", async () => {
  const { settings, keysJson, shared } = await open({ files: { [KEYS]: '{ "global": {} }' } });
  assert.equal(settings.snapshot().shortcut, "⇧⌘Space");
  assert.equal(settings.snapshot().shortcutIsDefault, true);
  await settings.recordShortcut("cmd-alt-v");
  assert.deepEqual(keysJson(), { global: { "cmd-alt-v": "voice.toggle" } });
  assert.equal(shared("shortcutOffered"), true);
});

test("Vocabulary is one word per line, saved to the settings file the Hint reads", async () => {
  const { settings, file } = await open({ files: { [SETTINGS]: '{ "vocabulary": ["Herdr"], "other": 1 }' } });
  assert.equal(settings.snapshot().vocabulary, "Herdr");

  await settings.setVocabulary("Herdr\n  Zustand \n\nHerdr\npnpm\n");

  assert.deepEqual(JSON.parse(file(SETTINGS)), { vocabulary: ["Herdr", "Zustand", "pnpm"], other: 1 });
});

test("Show the button when idle is on by default, saved to the file and shared with the Capsule", async () => {
  const { settings, file, shared } = await open({ files: { [SETTINGS]: null } });
  assert.equal(settings.snapshot().showWhenIdle, true);

  await settings.setShowWhenIdle(false);

  assert.equal(settings.snapshot().showWhenIdle, false);
  assert.equal(JSON.parse(file(SETTINGS)).showWhenIdle, false);
  assert.equal(shared("showWhenIdle"), false);
});

test("Language shows the macOS languages and the Chinese script Voice writes", async () => {
  const hant = await open({ languages: ["en-US", "zh-Hant-HK", "zh-Hans-HK"] });
  assert.deepEqual(hant.settings.snapshot().languages, ["en-US", "zh-Hant-HK", "zh-Hans-HK"]);
  assert.equal(hant.settings.snapshot().script, "traditional");
  assert.equal((await open({ languages: ["zh-Hans-CN"] })).settings.snapshot().script, "simplified");
  assert.equal((await open({ languages: ["en-US", "de-DE"] })).settings.snapshot().script, "as-recognized");
});

test("the speech engine row shows the model, its size and whether it is installed and running", async () => {
  const { settings } = await open({ engineRunning: true });
  assert.deepEqual(settings.snapshot().engine, {
    model: "large-v3-turbo q5_0",
    size: "574 MB",
    installed: true,
    running: true,
    removing: false,
  });
});

test("removing the model stops the Engine first, so the space is freed", async () => {
  const { settings, world } = await open({ engineRunning: true });

  await settings.removeModel();
  assert.equal(world.installed, true, "the model in use waits for a confirm");
  await settings.confirmRemove();

  assert.equal(world.freed, true);
  assert.equal(settings.snapshot().engine.installed, false);
  assert.equal(settings.snapshot().engine.running, false);
});

test("the show-or-hide shortcut is recorded on its own row and leaves the dictation one alone", async () => {
  const { settings, keysJson, shared } = await open();
  assert.equal(settings.snapshot().capsuleShortcut, "⌥⇧⌘Space");
  assert.equal(settings.snapshot().capsuleShortcutIsDefault, true);

  assert.equal((await settings.recordShortcut("cmd-ctrl-h", "capsule")).ok, true);

  assert.equal(keysJson().global["cmd-ctrl-h"], "voice.capsule");
  assert.equal(keysJson().global["cmd-shift-space"], "voice.toggle");
  assert.equal(settings.snapshot().capsuleShortcut, "⌃⌘H");
  assert.equal(settings.snapshot().shortcut, "⇧⌘Space");
  assert.equal(shared("capsuleShortcutOffered"), true);
});

test("the dictation chord is refused for the show-or-hide shortcut, and only that row shows why", async () => {
  const { settings } = await open();
  assert.equal((await settings.recordShortcut("cmd-shift-space", "capsule")).ok, false);
  assert.match(en(settings.snapshot().capsuleShortcutError), /voice\.toggle/);
  assert.equal(settings.snapshot().shortcutError, null);
});

test("the Capsule size is saved to settings.json and shared with every Capsule", async () => {
  const { settings, file, shared } = await open({ files: { [SETTINGS]: `{"vocabulary":["Herdr"]}` } });
  assert.equal(settings.snapshot().capsuleSize, "standard");

  await settings.setCapsuleSize("mini");

  assert.equal(settings.snapshot().capsuleSize, "mini");
  assert.equal(shared("capsuleSize"), "mini");
  assert.deepEqual(JSON.parse(file(SETTINGS)), { vocabulary: ["Herdr"], capsuleSize: "mini" });
});
