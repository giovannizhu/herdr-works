// The real host for the Dictation controller: thin adapters over herdr (exec, run, focus, toasts,
// shared state) and the macOS tools Voice drives (ffmpeg, whisper-server, osascript). Not
// unit-tested; the controller is, against a fake of these ports (tests/helpers/fake-host.js).
import * as fs from "fs/promises";
import * as herdr from "herdr";
import { readFocus } from "./core/focus.js";
import { parseGitFacts } from "./core/hint.js";
import { levelFromEnvelope } from "./core/level.js";
import {
  BYTES_PER_SECOND,
  CLIPBOARD,
  DETACH,
  ENGINE_START,
  GIT_FACTS,
  READ,
  SPEECH,
  STOP,
  TEXT,
  inferenceArgs,
  levelFile,
  parseSpeech,
  recorderArgs,
} from "./core/host-scripts.js";
import { MICROPHONE } from "./core/setup-scripts.js";
import { createSetupPort, dataPaths, ignore, languages, run, sharedStore, voiceDataDir } from "./setup-host.js";

export { writeShared } from "./setup-host.js";

// A WAV here replaces the microphone, played in real time: it lets the whole pipeline run on a Mac
// without a microphone (the RECIPE's Done when). Delete it to record from the microphone again.
export const RECORDER_CLIP_FILE = "recorder-clip.wav";

export function liveFocus() {
  return readFocus({ focused: herdr.focused(), agents: herdr.agents(), panes: herdr.panes() });
}

// Seconds to an even byte offset into a raw recording (whole 16-bit samples).
const toBytes = (seconds) => Math.max(0, Math.round(seconds * (BYTES_PER_SECOND / 2))) * 2;

export function createHost({ dataDir = voiceDataDir() } = {}) {
  const { path, models, settings: readSettings, stopEngine } = dataPaths(dataDir);
  const recordings = path("recordings");
  const ready = fs.mkdir(recordings, { recursive: true }).catch(ignore);
  let clips = 0;

  const recorder = {
    async start() {
      await ready;
      // A recorder left by a crashed copy must not keep the microphone open.
      await run("sh", ["-c", STOP, "sh", path("recorder.pid"), "ffmpeg"], 5000).catch(ignore);
      const audio = `${recordings}/dictation-${Date.now()}.pcm`;
      const clip = (await fs.exists(path(RECORDER_CLIP_FILE)).catch(() => false)) ? path(RECORDER_CLIP_FILE) : null;
      await run("sh", ["-c", DETACH, "sh", path("recorder.pid"), path("recorder.log"), ...recorderArgs({ audio, clip })], 5000);
      return { audio };
    },
    // Idempotent: a second stop (another copy, or after a handoff) finds no recorder and returns.
    async stop() {
      await run("sh", ["-c", STOP, "sh", path("recorder.pid"), "ffmpeg"], 5000);
    },
    // A WAV clip of the recording from `from` up to `to` (seconds), or up to what is captured now.
    async read(audio, from, to = null) {
      clips += 1;
      const clip = `${recordings}/clip-${Date.now()}-${clips}.wav`;
      const bounds = [String(toBytes(from)), ...(to === null ? [] : [String(toBytes(to))])];
      const stop = Number((await run("sh", ["-c", READ, "sh", audio, clip, ...bounds], 10_000)).trim());
      return { clip, end: stop / BYTES_PER_SECOND };
    },
    // The level meter: the envelope file is about 100 bytes a second, so it is read whole.
    async level(audio) {
      return levelFromEnvelope(await fs.readFile(levelFile(audio)).catch(() => null));
    },
    // A recording takes its envelope with it.
    async discard(file) {
      await fs.unlink(file).catch(ignore);
      if (file.endsWith(".pcm")) await fs.unlink(levelFile(file)).catch(ignore);
    },
    // Deletes every recording and clip except `keep`, sparing files written to in the last minute:
    // another copy may be recording into one right now.
    async sweep(keep) {
      await ready;
      const spare = keep ? ["!", "-path", keep] : [];
      const names = ["(", "-name", "dictation-*", "-o", "-name", "clip-*", ")"];
      await run("find", [recordings, ...names, "-mmin", "+1", ...spare, "-delete"], 5000).catch(ignore);
    },
  };

  const vad = {
    async speech(clip) {
      try {
        const [, vadModel] = await models();
        return parseSpeech(await run("sh", ["-c", SPEECH, "sh", vadModel, clip], 10_000));
      } catch (error) {
        if (error.exitCode === 3) error.code = "setup-missing";
        throw error;
      }
    },
  };

  const engine = {
    async ensureRunning() {
      await ready;
      // The model chosen in Voice settings; switching it stops the Engine, so this start loads it.
      const args = [path("engine.pid"), path("engine.log"), path("engine.sock"), ...(await models())];
      try {
        await run("sh", ["-c", ENGINE_START, "sh", DETACH, ...args], 45_000);
      } catch (error) {
        if (error.exitCode === 3) error.code = "setup-missing";
        throw error;
      }
    },
    async transcribe(clip, hint) {
      const stdout = await run("curl", inferenceArgs({ socket: path("engine.sock"), audio: clip, hint }), 65_000);
      const reply = JSON.parse(stdout);
      if (typeof reply?.text !== "string") throw new Error(reply?.error ?? "the Engine returned no text");
      return reply.text;
    },
    stop: stopEngine,
  };

  const setup = createSetupPort(dataDir);

  const mic = {
    async status() {
      // The test clip stands in for the microphone, so no permission is needed (or asked for).
      if (await fs.exists(path(RECORDER_CLIP_FILE)).catch(() => false)) return "granted";
      return (await run("osascript", ["-l", "JavaScript", "-e", MICROPHONE, "status"], 10_000)).trim();
    },
    async request() {
      const answer = await run("osascript", ["-l", "JavaScript", "-e", MICROPHONE, "request"], 180_000).catch(() => "");
      return answer.trim() === "granted" ? "granted" : "denied";
    },
  };

  // One Commit: save the pasteboard and write the text transient + current-host-only, re-check that
  // the Target still has keyboard focus (terminal.paste follows focus and takes no terminal), paste,
  // then restore the pasteboard unless someone copied in between.
  async function commit(terminal, text) {
    await ready;
    const saved = path("clipboard-saved.json");
    const textFile = path("clipboard-text.txt");
    await fs.writeFile(textFile, text);
    let pasted = false;
    try {
      const count = (await run("osascript", ["-l", "JavaScript", "-e", CLIPBOARD, "write", saved, textFile], 10_000)).trim();
      if (liveFocus()?.terminal === terminal) {
        herdr.run("terminal.paste");
        pasted = true;
      }
      await run("osascript", ["-l", "JavaScript", "-e", CLIPBOARD, "restore", saved, count], 10_000).catch(ignore);
    } finally {
      await fs.unlink(textFile).catch(ignore);
      await fs.unlink(saved).catch(ignore);
    }
    return pasted;
  }

  async function transform(text, id) {
    await ready;
    const textFile = path(`transform-${Date.now()}.txt`);
    await fs.writeFile(textFile, text);
    try {
      return (await run("osascript", ["-l", "JavaScript", "-e", TEXT, "transform", id, textFile], 10_000)).replace(/\n$/, "");
    } finally {
      await fs.unlink(textFile).catch(ignore);
    }
  }

  // On the Target's machine and in its folder; never anything from the terminal's screen.
  async function gitFacts(target) {
    if (!target?.folder) return { branch: null, files: [] };
    const result = await herdr.exec("sh", ["-c", GIT_FACTS, "sh"], { cwd: target.folder, on: target.machine ?? null, timeout: 5000 });
    return parseGitFacts(result.code === 0 ? result.stdout : "");
  }

  const settings = readSettings;

  return {
    store: sharedStore,
    focus: liveFocus,
    languages,
    transform,
    gitFacts,
    settings,
    notify: (toast) => herdr.notify(toast),
    recorder,
    vad,
    engine,
    setup,
    mic,
    commit,
  };
}
