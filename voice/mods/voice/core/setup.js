// First-run setup, shared by every surface that offers it (the Capsule and Voice settings): which
// steps a Mac still needs, how much they download, and the one Setup Run that installs them.
// GPUI-free and I/O-free: it talks to the world only through `host` ports. Mirrored into
// voice-settings (mirrors.json).
//
// One Setup Run at a time, whoever started it. Its progress lives in shared state (SETUP_KEY), so
// every surface shows the same run, and a write there re-renders every copy. The surface running it
// writes a heartbeat with each poll; when that surface closes, another one that is watching adopts
// the run (the host attaches to a step still running, because setup.pid is the lock).
//
// host ports:
//   store.get(key) / store.set(key, value)   shared `herdr-works.voice.*` state
//   notify({ title, body, level })            a toast
//   setup.inspect() -> { brew, whisper, ffmpeg, model, vad, selected }: what this Mac already has;
//     `selected` is the speech model in use (a MODEL_CHOICES id, or null for no model) and `model`
//     whether its file is there
//   setup.run(step, onProgress(fraction | null), { stopped }) one step of missingSteps(); fraction
//     0..1 when known; it polls about once a second and stops polling once `stopped()` is true
//   setup.use(id)                              records `id` as the speech model in use (Voice's copy)

import { DEFAULT_MODEL, VAD_MODEL, megabytes, modelChoice } from "./models.js";

export const SETUP_KEY = "setup";
// A Setup Run whose heartbeat is older than this has lost its surface; a watching one adopts it.
export const SETUP_STALE_MS = 5000;
// How many times something other than a Capsule copy stopped the Engine (Voice settings removing or
// switching the model); a copy that sees it change knows its warm Engine is gone.
export const ENGINE_STOPS_KEY = "engineStops";

/**
 * The setup steps a Mac still needs, in order, from `host.setup.inspect()`: programs (Homebrew
 * installs whisper.cpp, and ffmpeg when it is missing), then the selected speech model, then VAD.
 */
export function missingSteps(have) {
  const packages = [];
  if (!have.whisper) packages.push("whisper.cpp");
  if (!have.ffmpeg) packages.push("ffmpeg");
  const steps = packages.length ? [{ id: "programs", packages }] : [];
  if (!have.model) steps.push({ id: "model", model: modelChoice(have.selected ?? DEFAULT_MODEL).id });
  if (!have.vad) steps.push({ id: "vad" });
  return steps;
}

/** The bytes a step downloads (0 for Homebrew programs, whose size is not known ahead). */
export function stepBytes(step) {
  if (step.id === "model") return modelChoice(step.model).bytes;
  if (step.id === "vad") return VAD_MODEL.bytes;
  return 0;
}

/**
 * What the Set up button says setup will download ("575 MB" for the default model and VAD), or
 * null when nothing is downloaded (only Homebrew programs are missing).
 */
export function setupSize(steps) {
  const bytes = steps.reduce((sum, step) => sum + stepBytes(step), 0);
  return bytes ? megabytes(bytes) : null;
}

function firstLine(error) {
  return String(error?.message ?? error).split("\n")[0];
}

/**
 * The Setup Run as a surface shows it: { status: "running" | "failed" | "no-homebrew", size, step,
 * index, total, progress, packages?, error? }, or null when none shows (none, or the last one is done).
 */
export function setupProjection(raw) {
  if (!raw || typeof raw !== "object" || raw.status === "done") return null;
  const { owner: _owner, beat: _beat, at: _at, ...shown } = raw;
  return shown;
}

export function createSetup({ host, clock }) {
  const me = `${clock.now()}-${Math.random().toString(36).slice(2)}`;
  let running = false;
  let closed = false;

  const raw = () => host.store.get(SETUP_KEY);
  const write = (state) => {
    if (!closed) host.store.set(SETUP_KEY, { ...state, owner: me, beat: clock.now() });
  };

  // A run another surface is driving right now (its heartbeat is fresh).
  function drivenElsewhere() {
    const state = raw();
    return state?.status === "running" && state.owner !== me && clock.now() - (Number(state.beat) || 0) < SETUP_STALE_MS;
  }

  // Homebrew can report success and still leave a program out (an outdated whisper.cpp without
  // whisper-vad-speech-segments): check before going on, so a Dictation never starts half set up.
  async function programsInstalled(packages) {
    const missing = missingSteps(await host.setup.inspect()).find((step) => step.id === "programs")?.packages ?? [];
    const still = packages.filter((name) => missing.includes(name));
    if (still.length) throw new Error(`Homebrew finished, but ${still.join(" and ")} is still missing a program Voice needs`);
  }

  // Runs every missing step in order; `model` (Install in Voice settings) downloads that model in
  // place of the one in use. Without Homebrew it records the manual-steps notice instead, unless the
  // programs are already there. A downloaded model is put in use when no model in use is there.
  // Resolves true once everything is in place.
  async function run({ model = null } = {}) {
    if (running || closed || drivenElsewhere()) return false;
    running = true;
    let current = null;
    try {
      const have = await host.setup.inspect();
      const steps = missingSteps(model ? { ...have, model: false, selected: model } : have);
      const size = setupSize(steps);
      if (!have.brew && steps[0]?.id === "programs") {
        write({ status: "no-homebrew", size });
        return false;
      }
      for (const [i, step] of steps.entries()) {
        current = { status: "running", size, step: step.id, index: i + 1, total: steps.length, progress: null };
        if (step.packages) current.packages = step.packages;
        write(current);
        await host.setup.run(
          step,
          (fraction) => {
            if (typeof fraction === "number") current = { ...current, progress: fraction };
            write(current);
          },
          { stopped: () => closed },
        );
        if (closed) return false;
        if (step.packages) await programsInstalled(step.packages);
        if (step.id === "model" && !have.model) await host.setup.use(step.model);
      }
      write({ status: "done", at: clock.now() });
      host.notify({ title: "Voice is ready", body: "Focus an agent and start a Dictation.", level: "success" });
      return true;
    } catch (error) {
      if (closed) return false;
      write({ ...(current ?? { status: "failed", size: null }), status: "failed", progress: null, error: firstLine(error) });
      host.notify({ title: "Voice setup stopped", body: firstLine(error), level: "error" });
      return false;
    } finally {
      running = false;
    }
  }

  return {
    run,
    /** Adopts a run whose surface went away (its heartbeat is stale). Cheap: call it on a timer. */
    watch() {
      if (running || closed) return;
      const state = raw();
      if (state?.status === "running" && state.owner !== me && clock.now() - (Number(state.beat) || 0) >= SETUP_STALE_MS) run();
    },
    /** Whether a run is going on, here or on another surface. */
    busy: () => running || raw()?.status === "running",
    /** "Not now" on a failed run or the manual-steps notice. A running one keeps going. */
    dismiss() {
      const status = raw()?.status;
      if (status === "failed" || status === "no-homebrew") host.store.set(SETUP_KEY, null);
    },
    /** When the last run finished successfully (clock time), or null. */
    doneAt: () => (raw()?.status === "done" ? Number(raw().at) || null : null),
    projection: () => setupProjection(raw()),
    /** Stops driving the run (its step keeps going; another surface adopts it). */
    close() {
      closed = true;
    },
  };
}
