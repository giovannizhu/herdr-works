// The Dictation controller: every Dictation rule, no GPUI, no exec, no I/O. It talks to the world
// only through `host` ports and reads time from `clock`. The Capsule renders `snapshot()`.
//
// host ports:
//   focus()                      -> { terminal, isAgent, label, machine } | null (live keyboard focus)
//   notify({ title, body, level })  a toast
//   store.get(key) / store.set(key, value)   state every Capsule copy shares (survives a layout switch)
//   recorder.start() -> { audio }; recorder.stop(audio); recorder.discard(file);
//   recorder.read(audio, from, to?) -> { clip, end }: a clip file of the audio captured from `from`
//     up to `to` (seconds; default: everything captured so far), and where it ends
//   recorder.level(audio) -> 0..1: how loud the last moment of the recording is (the level meter)
//   recorder.sweep(keep) deletes left-behind recordings except `keep`
//   vad.speech(clip) -> [{ start, end }]  where the clip holds speech, in seconds from its start
//   engine.ensureRunning(); engine.transcribe(clip, hint) -> text; engine.stop()
//     ensureRunning rejects with `code: "setup-missing"` when whisper.cpp or its models are absent
//   setup.inspect() / setup.run(...)   first-run setup, as core/setup.js describes them
//   mic.status() -> "granted" | "denied" | "restricted" | "unknown"   Herdr's microphone permission
//   mic.request() -> "granted" | "denied"   shows the macOS prompt once and waits for the answer
//   languages() -> macOS AppleLanguages, most preferred first
//   transform(text, id) -> text   the macOS ICU transform ("Hans-Hant" or "Hant-Hans")
//   gitFacts(target) -> { branch, files }   read on the Target's machine and folder; files are
//                                          recently changed basenames, most recent first
//   settings() -> { vocabulary }            the Vocabulary from the Voice settings file
//   commit(terminal, text) -> boolean   pastes into the focused terminal; false when focus is not
//                                        `terminal` at the moment of the paste (nothing pasted)

import { buildHint } from "./hint.js";
import { ENGINE_STOPS_KEY, createSetup, missingSteps, setupSize } from "./setup.js";
import { hasHan, joinSeparator, scriptTransform, spaceCjk } from "./text.js";

export const ENGINE_IDLE_MS = 10 * 60_000;
// A recording handed over by a closing Capsule copy is finished by the next copy only this soon after;
// an older one (Herdr quit and started much later) is dropped rather than pasted out of the blue.
export const HANDOFF_MAX_AGE_MS = 60_000;

// Streaming (voice ADR 0001): while listening, a pass runs about this often. It asks VAD about the
// audio since the last Segment boundary, then either ends the Segment at a pause or re-sends the
// Segment's growing audio to the Engine for a new Preview.
export const PREVIEW_INTERVAL_MS = 600;
// Silence after speech that ends a Segment.
export const PAUSE_SECONDS = 0.7;
// When a stretch holds no speech, the boundary moves up to this close to its end, so a word that
// starts right at the edge is not cut in half.
const LEAD_IN_SECONDS = 0.5;

// A Dictation stops on its own this long after it started, so a forgotten one does not keep the
// microphone open.
export const MAX_DICTATION_MS = 5 * 60_000;

// After each Commit the Capsule shows a ✓ this long.
export const COMMIT_PULSE_MS = 600;

// A press on the mic button shorter than this is a tap: the Dictation keeps listening after the
// release, until the next tap or the shortcut. A longer press is a hold: the release stops it.
export const TAP_MS = 350;

export const PENDING_KEY = "pending";
export const ENGINE_USED_KEY = "engineUsedAt";
export const HANDOFF_KEY = "handoff";
export const LAST_SEGMENT_KEY = "lastSegment";
const LAST_SEGMENT_TARGETS = 32;

export { ENGINE_STOPS_KEY, missingSteps, setupSize };

const MIC_DENIED = {
  title: "Voice cannot use the microphone",
  body: "Turn it on in System Settings › Privacy & Security › Microphone.",
  level: "warning",
};

const NOT_AN_AGENT_TITLE = "Voice types only into agents";

function refusal(focus) {
  if (!focus?.terminal) {
    return { title: NOT_AN_AGENT_TITLE, body: "Focus an agent terminal, then try again.", level: "warning" };
  }
  return {
    title: NOT_AN_AGENT_TITLE,
    body: `${focus.label} is not an agent. Focus Claude Code, Codex or another agent.`,
    level: "warning",
  };
}

// Words waiting for one Target block a Dictation into another, so two Targets' words never interleave.
function waitingRefusal(waiting) {
  const words = waiting.count === 1 ? "1 Segment is" : `${waiting.count} Segments are`;
  return {
    title: `Voice is holding words for ${waiting.target}`,
    body: `${words} waiting. Focus ${waiting.target} to paste, or discard them.`,
    level: "warning",
  };
}

function startFailure(error) {
  return { title: "Voice could not start", body: firstLine(error), level: "error" };
}

function engineFailure(error) {
  return { title: "Voice could not recognize speech", body: firstLine(error), level: "error" };
}

// A paste that failed outright (not focus moving away): its words wait for the Target instead.
function pasteFailure(error) {
  return { title: "Voice could not paste", body: `${firstLine(error)}. The words wait; focus the agent again to paste them.`, level: "warning" };
}

function firstLine(error) {
  return String(error?.message ?? error).split("\n")[0];
}

// The Engine ends its text with a newline; a Commit must never carry one, because a newline in a
// paste is an Enter for many agents.
export function segmentText(raw) {
  return String(raw ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

// The Engine switches Chinese scripts at will; every Segment is turned into the script macOS
// prefers. A host failure leaves the text as the Engine wrote it rather than losing it.
async function inPreferredScript(host, current, text) {
  if (!hasHan(text)) return text;
  current.transform ??= host.languages().then(scriptTransform, () => null);
  const id = await current.transform;
  if (!id) return text;
  return host.transform(text, id).then((converted) => segmentText(converted) || text, () => text);
}

// Read once per Dictation, while the person talks. A failed read still leaves a Hint (the lead-in).
function readHint(host, target) {
  const facts = host.gitFacts(target).catch(() => ({}));
  const settings = host.settings().catch(() => ({}));
  return Promise.all([facts, settings]).then(([git, own]) =>
    buildHint({ branch: git?.branch, files: git?.files, vocabulary: own?.vocabulary }),
  );
}

export function createDictationController({ host, clock }) {
  // One Dictation at a time per copy. Each step checks `dictation === current` so a late async step
  // never acts on a Dictation that already ended.
  let dictation = null;
  let phase = "idle";
  let engine = "off";
  // ENGINE_STOPS_KEY as it was when the Engine last warmed up.
  let stopsSeen = null;
  let closed = false;
  let committedAt = null;

  // Setup: whether whisper.cpp, ffmpeg and both models are in place. Checked on the first Dictation
  // of each copy and trusted after that; an Engine that later reports them missing clears it. The
  // Setup Run itself is shared with Voice settings (core/setup.js); `offer` is this copy's own
  // "Set up" offer, made when a Dictation found something missing.
  let setUpDone = false;
  let offer = null;
  const setupRun = createSetup({ host, clock });

  async function setupReady() {
    if (setUpDone) return true;
    if (setupRun.busy()) return false;
    const missing = missingSteps(await host.setup.inspect());
    if (missing.length === 0) {
      setUpDone = true;
      return true;
    }
    offer = { status: "offer", size: setupSize(missing), at: clock.now() };
    return false;
  }

  // The Capsule's "Set up" (and "Try again"). A run already going on (from Voice settings) is not
  // started twice: the Capsule shows its progress instead.
  async function setUp() {
    if (closed) return;
    offer = null;
    if (await setupRun.run()) setUpDone = true;
  }

  // "Not now": hide the offer (or a finished failure); the next Dictation offers setup again.
  function dismissSetup() {
    offer = null;
    setupRun.dismiss();
  }

  // What the Capsule shows for setup: the shared run, else this copy's offer. A run that finished
  // after the offer was made (in Voice settings) answers it.
  function shownSetup() {
    const run = setupRun.projection();
    if (run) return run;
    const doneAt = setupRun.doneAt();
    if (offer && doneAt !== null && doneAt >= offer.at) offer = null;
    if (!offer) return null;
    const { at: _at, ...shown } = offer;
    return shown;
  }

  // Microphone permission belongs to Herdr; macOS asks once. Once allowed, this copy stops asking.
  let micAllowed = false;
  async function microphoneAllowed(target) {
    if (micAllowed) return true;
    let status = await host.mic.status();
    if (status !== "granted" && status !== "denied" && status !== "restricted") {
      const asking = { target };
      dictation = asking;
      phase = "asking";
      status = await host.mic.request();
      // The shortcut while macOS asks gave this Dictation up: whatever the answer, start nothing.
      if (dictation !== asking) return false;
      dictation = null;
      phase = "idle";
    }
    if (status !== "granted") {
      host.notify(MIC_DENIED);
      return false;
    }
    micAllowed = true;
    return true;
  }

  const pending = () => host.store.get(PENDING_KEY) ?? [];

  // The Pending Segments for the Target that waits longest (in practice the only one, since a
  // Dictation into another agent is refused while they wait), or null when nothing waits.
  function waiting() {
    const all = pending();
    if (all.length === 0) return null;
    const first = all[0].target;
    return { count: all.filter((s) => s.target.terminal === first.terminal).length, target: first.label, terminal: first.terminal };
  }

  function settle() {
    dictation = null;
    phase = "idle";
    host.store.set(ENGINE_USED_KEY, clock.now());
  }

  async function startEngine() {
    if (engine === "off") engine = "starting";
    try {
      const stops = host.store.get(ENGINE_STOPS_KEY);
      await host.engine.ensureRunning();
      stopsSeen = stops;
      engine = "warm";
    } catch (error) {
      engine = "off";
      throw error;
    }
  }

  // A start in progress (setup check, microphone check) ignores further presses.
  let starting = false;
  async function start() {
    if (starting) return;
    starting = true;
    try {
      await begin();
    } catch (error) {
      // Nothing that goes wrong while starting is silent, and none of it leaves the Capsule stuck.
      if (phase === "asking") {
        dictation = null;
        phase = "idle";
      }
      host.notify(startFailure(error));
    } finally {
      starting = false;
    }
  }

  // Once setup and the microphone are known to be fine, a start is synchronous, so the Capsule
  // shows listening on the very press; only a first start waits for the checks.
  async function begin() {
    if (!setUpDone && !(await setupReady())) return;
    const focus = host.focus();
    if (!focus?.terminal || !focus.isAgent) {
      host.notify(refusal(focus));
      return;
    }
    const held = waiting();
    if (held && held.terminal !== focus.terminal) {
      host.notify(waitingRefusal(held));
      return;
    }
    if (!micAllowed && !(await microphoneAllowed(focus))) return;
    const current = { target: focus, audio: null, from: 0, preview: "", startedAt: clock.now(), passAt: clock.now(), passing: null };
    current.hint = readHint(host, focus);
    current.transform = host.languages().then(scriptTransform, () => null);
    dictation = current;
    phase = "listening";
    // The Engine warms up while the person talks, so a cold start costs no words.
    current.recording = host.recorder.start().then(({ audio }) => {
      current.audio = audio;
    });
    current.engineReady = startEngine();
    const [recorded, warmed] = await Promise.allSettled([current.recording, current.engineReady]);
    if (recorded.status === "rejected" || warmed.status === "rejected") {
      await abandon(current, recorded.status === "rejected" ? recorded.reason : warmed.reason);
    }
  }

  // Ends a Dictation that cannot be recognized: stop and drop its audio, say why once.
  async function abandon(current, error) {
    if (dictation !== current) return;
    settle();
    if (current.audio) {
      await host.recorder.stop(current.audio).catch(() => {});
      await host.recorder.discard(current.audio).catch(() => {});
    }
    if (error?.code === "setup-missing") {
      setUpDone = false;
      const missing = missingSteps(await host.setup.inspect().catch(() => ({})));
      offer = { status: "offer", size: setupSize(missing), at: clock.now() };
      return;
    }
    host.notify(engineFailure(error));
  }

  // Where the first pause in `speech` ends a Segment, in seconds into a stretch `length` long:
  // the middle of a pause between two stretches of speech, or the end of a trailing pause. When
  // the recording has stopped (`final`), the end of the audio ends the last Segment.
  function firstPause(speech, length, final) {
    for (let i = 0; i < speech.length; i += 1) {
      const next = speech[i + 1]?.start ?? length;
      if (next - speech[i].end >= PAUSE_SECONDS) return i + 1 < speech.length ? (speech[i].end + next) / 2 : length;
    }
    return final ? length : null;
  }

  function previewCovers(current, speech) {
    const made = current.previewOf;
    if (!current.preview || made?.from !== current.from) return false;
    return speech.at(-1).end <= made.end - current.from;
  }

  // Every Engine result, Preview or Segment, goes through the same cleanup: one line, the preferred
  // Chinese script, a space between Chinese and Latin. A resumed Dictation reads its Hint here.
  async function recognize(current, clip) {
    try {
      current.hint ??= readHint(host, current.target);
      const hint = await current.hint;
      let raw;
      try {
        raw = await host.engine.transcribe(clip, hint);
      } catch (error) {
        error.engine = true;
        throw error;
      }
      current.revived = false;
      const text = segmentText(raw);
      return spaceCjk(await inPreferredScript(host, current, text));
    } finally {
      await host.recorder.discard(clip).catch(() => {});
    }
  }

  // One look at the audio since the last Segment boundary. Each pause in it ends a Segment, which
  // is recognized and committed in the order spoken; the speech after the last pause becomes the
  // Preview, or, once the recording has stopped (`final`), the last Segment. Silence never reaches
  // the Engine. A Dictation that ended meanwhile (a layout switch handed it over) commits nothing:
  // the next copy starts again from the boundary it was handed.
  async function pass(current, { final = false } = {}) {
    for (;;) {
      const slice = await host.recorder.read(current.audio, current.from);
      let speech;
      try {
        speech = await host.vad.speech(slice.clip);
      } catch (error) {
        await host.recorder.discard(slice.clip).catch(() => {});
        throw error;
      }
      const length = slice.end - current.from;
      if (speech.length === 0) {
        await host.recorder.discard(slice.clip).catch(() => {});
        current.from = final ? slice.end : Math.max(current.from, slice.end - LEAD_IN_SECONDS);
        current.preview = "";
        current.previewOf = null;
        return;
      }
      const cut = firstPause(speech, length, final);
      if (cut === null) {
        const text = await recognize(current, slice.clip);
        if (dictation === current) {
          current.preview = text;
          current.previewOf = { from: current.from, end: slice.end };
        }
        return;
      }
      // The tail pass: when all the speech left ends inside the audio the Preview was made from,
      // the Preview already is this Segment, and the Engine need not hear it again.
      const reused = final && cut >= length && previewCovers(current, speech);
      if (reused) await host.recorder.discard(slice.clip).catch(() => {});
      let segment = slice;
      if (cut < length) {
        await host.recorder.discard(slice.clip).catch(() => {});
        segment = await host.recorder.read(current.audio, current.from, current.from + cut);
      }
      const text = reused ? current.preview : await recognize(current, segment.clip);
      if (dictation !== current) return;
      current.from = segment.end;
      current.preview = "";
      current.previewOf = null;
      if (text) await deliver(current.target, text);
      if (cut >= length) return;
    }
  }

  // The level meter: read on every listening tick, also while the Engine is still cold.
  async function readLevel(current) {
    if (!current.audio) return;
    const level = await host.recorder.level(current.audio).catch(() => 0);
    if (dictation === current) current.level = Math.min(1, Math.max(0, Number(level) || 0));
  }

  // A streaming pass, at most one at a time and no more often than PREVIEW_INTERVAL_MS. Before the
  // Engine is warm the audio just keeps growing; the first pass after it warms up catches up.
  async function listen() {
    const current = dictation;
    if (!current?.audio || current.passing) return;
    if (engine === "off") return rewarm(current);
    if (engine !== "warm") return;
    if (clock.now() - current.passAt < PREVIEW_INTERVAL_MS) return;
    current.passAt = clock.now();
    current.passing = pass(current)
      .catch((error) => (revivable(current, error) ? rewarm(current) : abandon(current, error)))
      .finally(() => {
        current.passing = null;
      });
    await current.passing;
  }

  // An Engine that failed while it was believed warm (it crashed, or Voice settings stopped it) is
  // treated as a cold start, once per failure: the audio since the last Segment boundary stays, the
  // Capsule shows the Engine starting, and the next pass catches up. A second failure in a row ends
  // the Dictation as before.
  function revivable(current, error) {
    if (!error?.engine || current.revived) return false;
    current.revived = true;
    engine = "off";
    return true;
  }

  function rewarm(current) {
    current.engineReady = startEngine();
    return current.engineReady.catch((error) => abandon(current, error));
  }

  // Voice settings stopped the Engine (its model was removed): this copy's warm Engine is gone.
  function noticeEngineStops() {
    if (engine === "warm" && host.store.get(ENGINE_STOPS_KEY) !== stopsSeen) engine = "off";
  }

  async function stop() {
    const current = dictation;
    phase = "finishing";
    try {
      await current.recording;
      await host.recorder.stop(current.audio);
      await current.engineReady;
    } catch (error) {
      return abandon(current, error);
    }
    await current.passing;
    await finish(current);
  }

  // Recognize what a stopped recording holds after its last Segment boundary, deliver it, and end.
  async function finish(current) {
    if (dictation !== current) return;
    try {
      await pass(current, { final: true });
    } catch (error) {
      if (!revivable(current, error)) return abandon(current, error);
      try {
        await startEngine();
        await pass(current, { final: true });
      } catch (again) {
        return abandon(current, again);
      }
    }
    if (dictation !== current) return;
    settle();
    await host.recorder.discard(current.audio).catch(() => {});
  }

  // The Capsule's ✕: the words not committed yet (the Preview, a Segment still being recognized)
  // are thrown away and the recording is deleted. Committed and Pending Segments stay.
  async function cancel() {
    const current = dictation;
    if (closed || !current) return;
    if (phase === "asking") return giveUpAsking();
    settle();
    try {
      await current.recording;
    } catch {
      return;
    }
    await host.recorder.stop(current.audio).catch(() => {});
    await current.passing;
    await host.recorder.discard(current.audio).catch(() => {});
  }

  // The Capsule copy is closing: a layout switch (the next copy opens at once) or Herdr quitting.
  // The recorder stops here; the Engine does not, so a layout switch keeps it warm (its watchdog
  // ends it when Herdr quits). The recording and its last Segment boundary are handed over through
  // the store for the next copy.
  async function close() {
    setupRun.close();
    closed = true;
    const current = dictation;
    dictation = null;
    if (!current?.recording) return;
    const handOver = () => {
      if (!current.audio) return;
      host.store.set(HANDOFF_KEY, { audio: current.audio, from: current.from, target: current.target, at: clock.now() });
      return host.recorder.stop(current.audio);
    };
    if (current.audio) return handOver();
    // Still starting: hand over as soon as the recorder reports its file.
    return current.recording.then(handOver, () => {});
  }

  // A new Capsule copy finishes the recording a closing copy handed over (once, and only if fresh).
  // It also deletes recordings nobody will finish: Herdr can quit before the closing copy's
  // handoff reaches the store, which leaves the stopped recording on disk.
  async function resume() {
    if (closed || dictation) return;
    // Learn setup and microphone state up front so the first press needs no checks.
    await setupReady().catch(() => {});
    offer = null;
    micAllowed = micAllowed || (await Promise.resolve(host.mic.status()).catch(() => null)) === "granted";
    if (closed || dictation) return;
    const handoff = host.store.get(HANDOFF_KEY);
    await host.recorder.sweep(handoff?.audio ?? null).catch(() => {});
    if (!handoff) return;
    host.store.set(HANDOFF_KEY, null);
    await host.recorder.stop(handoff.audio).catch(() => {});
    if (!(clock.now() - handoff.at <= HANDOFF_MAX_AGE_MS)) {
      await host.recorder.discard(handoff.audio).catch(() => {});
      return;
    }
    const current = { target: handoff.target, audio: handoff.audio, from: handoff.from ?? 0, preview: "", passing: null };
    dictation = current;
    phase = "finishing";
    try {
      await startEngine();
    } catch (error) {
      return abandon(current, error);
    }
    await finish(current);
  }

  // Commit only while the Target has focus; the host re-checks focus right before it pastes and
  // reports false when focus moved in between. Anything not pasted waits for the Target, after any
  // words already waiting for it.
  async function deliver(target, words) {
    const waitingHere = pending().some((segment) => segment.target.terminal === target.terminal);
    let failed = false;
    if (!waitingHere && host.focus()?.terminal === target.terminal) {
      try {
        if (await commitJoined(target.terminal, words)) return;
      } catch (error) {
        failed = true;
        host.notify(pasteFailure(error));
      }
    }
    host.store.set(PENDING_KEY, [...pending(), { target, text: words }]);
    if (failed) return;
    // Focus can leave and come back while the paste is tried: focusChanged ran before these words
    // were waiting, so nothing else would flush them (and every later Segment would wait behind).
    if (host.focus()?.terminal === target.terminal) await focusChanged();
  }

  // Every paste, streaming or a Pending flush, joins the words to what this Target got last, so a
  // Segment dropped by Discard never decides the separator.
  async function commitJoined(terminal, words) {
    const last = host.store.get(LAST_SEGMENT_KEY) ?? {};
    if (!(await host.commit(terminal, joinSeparator(last[terminal], words) + words))) return false;
    committedAt = clock.now();
    const { [terminal]: _, ...others } = host.store.get(LAST_SEGMENT_KEY) ?? {};
    const kept = Object.entries(others).slice(-(LAST_SEGMENT_TARGETS - 1));
    host.store.set(LAST_SEGMENT_KEY, { ...Object.fromEntries(kept), [terminal]: [...words].slice(-1).join("") });
    return true;
  }


  // Render calls this often; one flush at a time keeps a Segment from being pasted twice.
  let flushing = false;
  async function focusChanged() {
    const terminal = host.focus()?.terminal;
    if (!terminal || flushing || closed) return;
    flushing = true;
    try {
      for (;;) {
        const waiting = pending();
        const next = waiting.findIndex((segment) => segment.target.terminal === terminal);
        if (next < 0) return;
        try {
          if (!(await commitJoined(terminal, waiting[next].text))) return;
        } catch (error) {
          host.notify(pasteFailure(error));
          return;
        }
        const now = pending();
        const done = now.findIndex((segment) => JSON.stringify(segment) === JSON.stringify(waiting[next]));
        host.store.set(PENDING_KEY, now.filter((_, i) => i !== done));
      }
    } finally {
      flushing = false;
    }
  }

  // The Capsule's Discard button: the waiting words are dropped, unpasted. A running Dictation goes on.
  async function discardPending() {
    if (closed) return;
    host.store.set(PENDING_KEY, []);
  }

  async function shortcut() {
    if (closed) return;
    // The shortcut takes over from a hold: its later release must not stop the next Dictation.
    pressedAt = null;
    if (phase === "idle") return start();
    if (phase === "asking") return giveUpAsking();
    if (phase === "listening") return stop();
  }

  // While macOS asks for the microphone nothing records yet: dropping the Dictation is enough, and
  // whatever the person answers then starts nothing.
  function giveUpAsking() {
    dictation = null;
    phase = "idle";
  }

  // Hold-to-talk on the Capsule's mic button.
  let pressedAt = null;

  // While listening the button is a stop button: a press stops at once, and its release does nothing.
  async function press() {
    if (closed) return;
    pressedAt = null;
    if (phase === "listening") return stop();
    if (phase === "asking") return giveUpAsking();
    if (phase !== "idle") return;
    pressedAt = clock.now();
    return start();
  }

  async function release() {
    if (pressedAt === null) return;
    const heldFor = clock.now() - pressedAt;
    pressedAt = null;
    if (heldFor < TAP_MS) return;
    if (phase === "listening") return stop();
  }

  async function tick() {
    if (closed) return;
    noticeEngineStops();
    if (phase === "listening") {
      if (clock.now() - dictation.startedAt >= MAX_DICTATION_MS) {
        host.notify({ title: "Voice stopped after 5 minutes", body: "Start again to keep talking.", level: "info" });
        return stop();
      }
      await readLevel(dictation);
      return listen();
    }
    if (phase !== "idle") return;
    const usedAt = host.store.get(ENGINE_USED_KEY);
    if (typeof usedAt !== "number" || clock.now() - usedAt < ENGINE_IDLE_MS) return;
    host.store.set(ENGINE_USED_KEY, null);
    engine = "off";
    await host.engine.stop();
  }

  function projectWaiting() {
    const held = waiting();
    return held && { count: held.count, target: held.target };
  }

  return {
    shortcut,
    press,
    release,
    cancel,
    focusChanged,
    discardPending,
    tick,
    close,
    resume,
    setUp,
    dismissSetup,
    /** Adopts a Setup Run whose surface closed; call it on a timer. */
    watchSetup: () => setupRun.watch(),
    snapshot: () => ({
      phase,
      target: dictation?.target.label ?? null,
      engine,
      preview: dictation?.preview ?? "",
      level: phase === "listening" ? (dictation?.level ?? 0) : 0,
      pending: pending().length,
      setup: shownSetup(),
      committed: committedAt !== null && clock.now() - committedAt < COMMIT_PULSE_MS,
      waiting: projectWaiting(),
      // Idle with focus off an agent: a press would only explain why in a toast.
      dimmed: phase === "idle" && !host.focus()?.isAgent,
    }),
  };
}
