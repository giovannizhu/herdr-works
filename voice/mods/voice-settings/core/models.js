// The speech models Voice offers and the VAD model, pinned by size and SHA-256 so setup never uses a
// truncated or swapped file. Hugging Face serves them (the whisper.cpp project's repos). Plain data,
// GPUI-free; mirrored into voice-settings (mirrors.json).

const WHISPER = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

/** The models Voice settings lets the person choose, best first. `id` is what settings.json stores. */
export const MODEL_CHOICES = Object.freeze([
  Object.freeze({
    id: "large-v3-turbo-q5_0",
    name: "large-v3-turbo q5_0",
    file: "ggml-large-v3-turbo-q5_0.bin",
    url: `${WHISPER}/ggml-large-v3-turbo-q5_0.bin`,
    bytes: 574_041_195,
    sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
  }),
  Object.freeze({
    id: "large-v3-turbo-q8_0",
    name: "large-v3-turbo q8_0",
    file: "ggml-large-v3-turbo-q8_0.bin",
    url: `${WHISPER}/ggml-large-v3-turbo-q8_0.bin`,
    bytes: 874_188_075,
    sha256: "317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1",
  }),
  Object.freeze({
    id: "small-q5_1",
    name: "small q5_1",
    file: "ggml-small-q5_1.bin",
    url: `${WHISPER}/ggml-small-q5_1.bin`,
    bytes: 190_085_487,
    sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
  }),
]);

export const DEFAULT_MODEL = "large-v3-turbo-q5_0";

/** The Silero VAD model streaming uses to find pauses; the same whichever speech model is chosen. */
export const VAD_MODEL = Object.freeze({
  file: "ggml-silero-v5.1.2.bin",
  url: "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin",
  bytes: 885_098,
  sha256: "29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf",
});

/**
 * Where Voice settings looks for catalog models already on this Mac, besides Voice's own models
 * folder (core/setup-scripts.js MODELS_SCAN; RECIPE.md lists them): Homebrew's whisper-cpp share
 * folder (both prefixes), the whisper cache folder and a voice-spike checkout in the home folder.
 */
export const MODEL_PLACES = Object.freeze([
  "/opt/homebrew/share/whisper-cpp",
  "/usr/local/share/whisper-cpp",
  "~/.cache/whisper",
  "~/voice-spike",
]);

/** The catalog model a file of `bytes` could be (its SHA-256 decides), or null. */
export function modelOfSize(bytes) {
  return MODEL_CHOICES.find((m) => m.bytes === Number(bytes)) ?? null;
}

/** The chosen model, or the default for an unknown or missing id. */
export function modelChoice(id) {
  return MODEL_CHOICES.find((m) => m.id === id) ?? MODEL_CHOICES.find((m) => m.id === DEFAULT_MODEL);
}

/** "574 MB": a size as the Set up button and Voice settings show it. */
export function megabytes(bytes) {
  return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}
