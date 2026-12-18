// A fake world for the Dictation controller: terminals with input boxes, keyboard focus, a recorder,
// an Engine, a pasteboard-free Commit that pastes into whatever has focus (as `terminal.paste` does),
// toasts, and shared state. Tests read outcomes from it, never the controller's internals.
//
// Audio is a timeline of what the person says while a recording runs: `say(text)` adds speech,
// `pause(seconds)` adds silence. VAD finds the speech in a stretch of it, and the Engine hears the
// words of every spoken piece the stretch covers. A piece the stretch cuts off is heard as its
// `early` guess (or its first words), the way a real Engine guesses at a half-finished sentence.
// Like whisper, the Engine makes words up when it is given nothing but silence.

export const CLAUDE = { terminal: "t1", isAgent: true, label: "claude · api", machine: null };
export const CODEX = { terminal: "t2", isAgent: true, label: "codex · web", machine: null };
export const ZSH = { terminal: "t3", isAgent: false, label: "zsh", machine: null };
export const REMOTE = { terminal: "devbox/t9", isAgent: true, label: "claude · devbox", machine: "devbox", folder: "/home/dev/shop" };

export function createFakeClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms) {
      now += ms;
    },
  };
}

import { DEFAULT_MODEL, modelChoice } from "../../mods/voice/core/models.js";
import { parseSettings } from "../../mods/voice/core/settings.js";

export const SETTINGS_PATH = "/app/data/herdr-works/voice/settings.json";
export const KEYS_PATH = "/app/keys.json";

// keys() as Herdr reports it for a keys.json text.
export function liveKeys(text) {
  let file;
  try {
    file = JSON.parse(text ?? "null");
  } catch {
    return [];
  }
  return Object.entries(file ?? {}).flatMap(([section, bindings]) =>
    Object.entries(bindings ?? {}).map(([keys, action]) => ({ section, keys, action })),
  );
}

// What a Mac has before setup: Homebrew, the two programs Voice runs, and the two model files.
export const FRESH_MAC = { brew: true, whisper: false, ffmpeg: false, model: false, vad: false };
export const READY_MAC = { brew: true, whisper: true, ffmpeg: true, model: true, vad: true };

// A few Simplified/Traditional pairs stand in for the macOS ICU transform.
const HANS_HANT = [["这", "這"], ["个", "個"], ["测", "測"], ["试", "試"], ["运", "運"], ["说", "說"], ["组", "組"], ["件", "件"]];

function icuTransform(text, id) {
  const [from, to] = id === "Hans-Hant" ? [0, 1] : [1, 0];
  let out = text;
  for (const pair of HANS_HANT) out = out.split(pair[from]).join(pair[to]);
  return out;
}

const EPSILON = 1e-9;

function heard(piece, from, to) {
  if (from <= piece.start + EPSILON && to >= piece.end - EPSILON) return piece.text;
  if (piece.early !== undefined) return piece.early;
  const words = piece.text.trim().split(/\s+/);
  const share = (Math.min(to, piece.end) - Math.max(from, piece.start)) / (piece.end - piece.start);
  return words.slice(0, Math.floor(words.length * share)).join(" ");
}

// `mac`: what is installed (see FRESH_MAC). `mic`: Herdr's microphone permission.
// `coldStart`: the Engine takes until `world.warmEngine()` to start, as a cold whisper-server does.
// `models`: the speech models in Voice's models folder (by id; the default when `mac.model`).
// `found`: ggml files elsewhere on this Mac, as [{ path, bytes, sha256 }].
export function createFakeHost({
  focus = CLAUDE,
  mac = READY_MAC,
  mic = "granted",
  coldStart = false,
  languages = ["en-US"],
  repos = {},
  vocabulary = [],
  keysFile = '{ "global": {} }\n',
  models: modelIds = null,
  found = [],
} = {}) {
  const terminals = new Map([CLAUDE, CODEX, ZSH, REMOTE].map((t) => [t.terminal, { ...t, input: "" }]));
  const toasts = [];
  const shared = new Map();
  let focused = focus;
  let recording = null;
  let count = 0;
  let engineRunning = false;
  let engineStarts = 0;
  let transcriptions = 0;
  let warm = null;
  const warming = coldStart ? new Promise((resolve) => (warm = resolve)) : null;
  // Hook run between the focus check and the paste, to model focus moving in that gap.
  let beforePaste = null;
  // The next paste fails outright (osascript or the pasteboard erroring), with this message.
  let pasteError = null;
  // Hook run while the Engine recognizes a clip, to model something happening during a pass.
  let duringRecognition = null;
  // audio -> { length (seconds), pieces: [{ start, end, text, early }] }
  const recordings = new Map();
  const installed = { ...mac };
  // Speech models downloaded into Voice's models folder, by id.
  const models = new Set(modelIds ?? (mac.model ? [DEFAULT_MODEL] : []));
  delete installed.model;
  const elsewhere = found.map((f) => ({ ...f }));
  const hashed = [];
  // Files Voice settings reads and writes (compare-and-swap, as writeTextFile does).
  const disk = new Map(keysFile === null ? [] : [[KEYS_PATH, keysFile]]);
  const chosen = () => parseSettings(disk.get(SETTINGS_PATH) ?? null);
  const selected = () => chosen().model;
  // Where the model in use is (its own path, or Voice's models folder), or null for no model.
  const inUsePath = () => {
    const { model, modelPath } = chosen();
    if (!model) return null;
    return modelPath ?? `/app/data/herdr-works/voice/models/${modelChoice(model).file}`;
  };
  const inUsePresent = () => {
    const { model, modelPath } = chosen();
    if (!model) return false;
    return modelPath ? elsewhere.some((f) => f.path === modelPath) : models.has(model);
  };
  let engineModel = null;
  let engineModelPath = null;
  // The setup step running now: the test reports its progress and ends it.
  let step = null;
  let micState = mic;
  // The next microphone check fails outright (osascript throwing), with this message.
  let micError = null;
  let micAnswer = null;
  const hints = [];
  const gitReads = [];
  let transforms = 0;
  let preferred = [...languages];
  // clip -> { audio, from, to }
  const clips = new Map();
  const pastes = [];

  const piecesIn = (clip) =>
    recordings.get(clip.audio)?.pieces.filter((p) => p.end > clip.from + EPSILON && p.start < clip.to - EPSILON) ?? [];

  const host = {
    focus: () => (focused ? { ...focused } : null),
    notify: (toast) => toasts.push(toast),
    store: {
      get: (key) => (shared.has(key) ? structuredClone(shared.get(key)) : null),
      set: (key, value) => shared.set(key, structuredClone(value)),
    },
    recorder: {
      async start() {
        count += 1;
        const audio = `dictation-${count}.pcm`;
        recording = audio;
        recordings.set(audio, { length: 0, pieces: [] });
        return { audio };
      },
      async stop(audio) {
        if (recording === audio) recording = null;
      },
      // The audio captured from `from` (seconds) up to `to`, or up to now.
      async read(audio, from, to = null) {
        const length = recordings.get(audio)?.length ?? 0;
        const end = to === null ? length : Math.min(to, length);
        count += 1;
        const clip = `clip-${count}.wav`;
        clips.set(clip, { audio, from, to: end });
        return { clip, end };
      },
      async discard(file) {
        recordings.delete(file);
        clips.delete(file);
      },
      // How loud the recording is right now, 0 to 1: loud while the person is talking, quiet in a pause.
      async level(audio) {
        const timeline = recordings.get(audio);
        if (!timeline) return 0;
        return timeline.pieces.some((p) => Math.abs(p.end - timeline.length) < EPSILON) ? 0.8 : 0.05;
      },
      // The real host also spares any file written to in the last minute (a live recording).
      async sweep(keep) {
        for (const audio of [...recordings.keys()]) if (audio !== keep) recordings.delete(audio);
      },
    },
    vad: {
      // Speech in the clip, in seconds from the clip's start; touching pieces are one stretch.
      async speech(file) {
        if (!installed.whisper || !installed.vad) {
          const error = new Error("whisper-vad-speech-segments is not installed");
          error.code = "setup-missing";
          throw error;
        }
        const clip = clips.get(file);
        const stretches = [];
        for (const p of piecesIn(clip)) {
          const start = Math.max(p.start, clip.from) - clip.from;
          const end = Math.min(p.end, clip.to) - clip.from;
          const last = stretches.at(-1);
          if (last && start - last.end < EPSILON) last.end = end;
          else stretches.push({ start, end });
        }
        return stretches;
      },
    },
    engine: {
      async ensureRunning() {
        if (!installed.whisper || !inUsePresent() || !installed.vad) {
          const error = new Error("whisper-server is not installed");
          error.code = "setup-missing";
          throw error;
        }
        if (!engineRunning) engineStarts += 1;
        await warming;
        if (!engineRunning) {
          engineModel = selected();
          engineModelPath = inUsePath();
        }
        engineRunning = true;
      },
      async transcribe(file, hint) {
        if (!engineRunning) throw new Error("engine is not running");
        hints.push(hint);
        const clip = clips.get(file);
        transcriptions += 1;
        await duringRecognition?.();
        const pieces = piecesIn(clip);
        if (pieces.length === 0) return " Thank you for watching.";
        return pieces.map((p) => heard(p, clip.from, clip.to)).join(" ");
      },
      async stop() {
        engineRunning = false;
      },
    },
    setup: {
      async inspect() {
        return { ...installed, model: inUsePresent(), selected: selected() };
      },
      // Records the model in use in settings.json (Voice's own copy of it).
      async use(id) {
        let file = {};
        try {
          file = JSON.parse(disk.get(SETTINGS_PATH) ?? "{}") ?? {};
        } catch {}
        disk.set(SETTINGS_PATH, `${JSON.stringify({ ...file, model: id, modelPath: null }, null, 2)}\n`);
      },
      run(next, onProgress) {
        return new Promise((resolve, reject) => {
          step = { ...next, onProgress, resolve, reject };
        });
      },
    },
    mic: {
      async status() {
        if (micError) {
          const message = micError;
          micError = null;
          throw new Error(message);
        }
        return micState;
      },
      request() {
        return new Promise((resolve) => {
          micAnswer = (allowed) => {
            micState = allowed ? "granted" : "denied";
            resolve(micState);
          };
        });
      },
    },
    // macOS AppleLanguages, most preferred first.
    languages: async () => [...preferred],
    async transform(text, id) {
      transforms += 1;
      return icuTransform(text, id);
    },
    // Git facts for a terminal, read on its machine; `repos` is keyed by terminal.
    async gitFacts(target) {
      gitReads.push({ terminal: target.terminal, machine: target.machine, folder: target.folder ?? null });
      const repo = repos[target.terminal];
      if (!repo) return { branch: null, files: [] };
      return { branch: repo.branch ?? null, files: [...(repo.files ?? [])] };
    },
    settings: async () => ({ vocabulary: [...vocabulary] }),
    async commit(terminal, text) {
      beforePaste?.();
      if (pasteError) {
        const message = pasteError;
        pasteError = null;
        throw new Error(message);
      }
      if (!focused || focused.terminal !== terminal) return false;
      const box = terminals.get(focused.terminal);
      box.input += text;
      pastes.push({ terminal, text });
      return true;
    },
  };

  const timeline = () => recordings.get(recording);

  // The ports Voice settings (core/settings.js) uses, over the same Mac, shared state and toasts.
  const settingsHost = {
    paths: { settings: SETTINGS_PATH, keys: KEYS_PATH },
    readText: async (path) => disk.get(path) ?? null,
    async writeText(path, text, expected) {
      if ((disk.get(path) ?? null) !== expected) throw new Error("stale snapshot");
      disk.set(path, text);
    },
    keys: () => liveKeys(disk.get(KEYS_PATH)),
    store: host.store,
    notify: host.notify,
    languages: host.languages,
    engine: { running: async () => engineRunning, stop: host.engine.stop },
    models: {
      downloaded: async () => [...models],
      async remove(id) {
        models.delete(id);
      },
      scan: async () => elsewhere.map(({ path, bytes }) => ({ path, bytes })),
      async hash(path) {
        hashed.push(path);
        return elsewhere.find((f) => f.path === path)?.sha256 ?? null;
      },
    },
    setup: host.setup,
  };

  return {
    host,
    settingsHost,
    /** A file Voice settings wrote (settings.json, keys.json), or null. */
    file: (path) => disk.get(path) ?? null,
    /** The speech model the running Engine loaded, or null. */
    engineModel: () => (engineRunning ? engineModel : null),
    /** The file the running Engine loaded the model from, or null. */
    engineModelPath: () => (engineRunning ? engineModelPath : null),
    /** The files models.hash() read, in order. */
    hashed: () => [...hashed],
    /** The ggml files elsewhere on this Mac, by path. */
    foundFiles: () => elsewhere.map((f) => f.path),
    downloadedModels: () => [...models],
    focus(t) {
      focused = t;
    },
    // Speech into the running recording: `seconds` long, heard as `early` while cut off.
    say(text, { seconds = 1, early } = {}) {
      const audio = timeline();
      if (!audio) return;
      audio.pieces.push({ start: audio.length, end: audio.length + seconds, text, early });
      audio.length += seconds;
    },
    pause(seconds) {
      const audio = timeline();
      if (audio) audio.length += seconds;
    },
    // A cold Engine finishes starting.
    warmEngine() {
      warm?.();
    },
    beforePaste(fn) {
      beforePaste = fn;
    },
    failNextPaste(message) {
      pasteError = message;
    },
    duringRecognition(fn) {
      duringRecognition = fn;
    },
    input: (t) => terminals.get(t.terminal).input,
    pastes,
    toasts,
    /** The setup step running now ("programs", "model", "vad"), with what it installs, or null. */
    setupStep: () => (step ? { id: step.id, packages: step.packages ?? [], ...(step.model ? { model: step.model } : {}) } : null),
    progress(fraction) {
      step.onProgress(fraction);
    },
    /** Ends the running step successfully; `installs: false` models a step that installed nothing. */
    finishStep({ installs = true } = {}) {
      const done = step;
      step = null;
      if (!installs) done.resolve();
      else if (done.id === "programs") for (const name of done.packages) installed[name === "whisper.cpp" ? "whisper" : name] = true;
      else if (done.id === "model") models.add(done.model);
      else installed[done.id] = true;
      done.resolve();
    },
    failStep(message) {
      const done = step;
      step = null;
      done.reject(new Error(message));
    },
    /** Deletes an installed part ("model", "vad", "whisper", "ffmpeg") behind Voice's back. */
    remove(part) {
      if (part === "model") models.delete(selected());
      else installed[part] = false;
    },
    /** The next microphone check throws (the osascript failing), once. */
    failNextMicCheck(message) {
      micError = message;
    },
    /** The macOS microphone prompt is showing. */
    micAsking: () => micAnswer !== null,
    answerMic(allowed) {
      const answer = micAnswer;
      micAnswer = null;
      answer(allowed);
    },
    /** The Engine dies behind Voice's back (a crash, or Voice settings stopping it). */
    crashEngine() {
      engineRunning = false;
    },
    isRecording: () => recording !== null,
    engineRunning: () => engineRunning,
    engineStarts: () => engineStarts,
    transcriptions: () => transcriptions,
    hasRecording: (audio) => recordings.has(audio),
    setLanguages(list) {
      preferred = [...list];
    },
    hints,
    gitReads,
    transforms: () => transforms,
    recordingsLeft: () => recordings.size,
    clipsLeft: () => clips.size,
  };
}
