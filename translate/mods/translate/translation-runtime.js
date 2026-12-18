// Production Herdr adapter for the shared Translation Runtime: wires Herdr host capabilities
// (local files, fetch, exec, cx.spawn, active layout) into core/translation-runtime.js. Module
// scope so runtime state outlives every close + reopen of a Loupe move.

import * as fs from "fs/promises";
import * as herdr from "herdr";
import { createLocalStore } from "./core/local-store.js";
import { createTranslationRuntime } from "./core/translation-runtime.js";

export const runtime = createTranslationRuntime({
  store: () => createLocalStore({
    appHome: herdr.appHome(),
    readTextFile: (path, options) => herdr.readTextFile(path, options),
    writeTextFile: (path, text, expected) => herdr.writeTextFile(path, text, expected),
    mkdir: (path, options) => fs.mkdir(path, options),
  }),
  fetch: (url, options) => fetch(url, options),
  exec: (command, args, options) => herdr.exec(command, args, options),
  spawn: (task, cx) => cx.spawn(async (acx) => task((ms) => acx.sleep(ms))),
  layoutName: () => {
    try {
      const name = herdr.shared?.("layout");
      if (typeof name === "string" && name) return name;
    } catch {}
    return "main";
  },
});

export const {
  ensureLoaded,
  translationView,
  whenLoaded,
  currentSettings,
  activeLayoutName,
  cachedCount,
  cachedBytes,
  updateSettings,
  dispatch,
  isSending,
  holdOpener,
  releaseOpener,
  abandonRequests,
  markShown,
  maybeSaveCache,
  requestTranslation,
  unfold,
  clearCache,
  retry,
  saveApiKey,
  selectProvider,
  saveProjectId,
  testAdc,
  importKeyFromShell,
  translateReply,
} = runtime;
