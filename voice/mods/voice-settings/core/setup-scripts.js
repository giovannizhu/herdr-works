// Shell and JXA programs for first-run setup and the microphone permission. Plain data, GPUI-free.
// The files setup downloads are in models.js.
// Every value reaches a script as a positional argument ("$1"), never spliced into script text.

// Herdr may start without Homebrew on PATH when launched from the desktop; both Homebrew prefixes are tried.
const BREW_PATH = 'PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"; export PATH';

/**
 * sh -c SETUP_INSPECT sh <model> <vad-model>
 * Prints what this Mac already has, one `name=0|1` per line: brew, whisper, ffmpeg, model, vad.
 * `whisper` needs both whisper.cpp programs Voice runs: `whisper-server` (the Engine) and
 * `whisper-vad-speech-segments` (streaming's VAD), which older whisper.cpp builds lack.
 */
export const SETUP_INSPECT = [
  BREW_PATH,
  'has() { if "$@" >/dev/null 2>&1; then echo 1; else echo 0; fi; }',
  'echo "brew=$(has command -v brew)"',
  'all() { for p in "$@"; do command -v "$p" || return 1; done; }',
  'echo "whisper=$(has all whisper-server whisper-vad-speech-segments)"',
  'echo "ffmpeg=$(has command -v ffmpeg)"',
  'echo "model=$(has test -f "$1")"',
  'echo "vad=$(has test -f "$2")"',
].join("\n");

/** Reads SETUP_INSPECT's output into { brew, whisper, ffmpeg, model, vad } booleans. */
export function parseInspect(stdout) {
  const have = { brew: false, whisper: false, ffmpeg: false, model: false, vad: false };
  for (const line of String(stdout ?? "").split("\n")) {
    const [name, value] = line.trim().split("=");
    if (name in have) have[name] = value === "1";
  }
  return have;
}

/**
 * sh -c MODELS_SCAN sh <folder>...
 * Lists the ggml-*.bin files in each folder (and one level below it), one `<bytes>\t<path>` per
 * line; a folder starting with `~/` is under $HOME, and a missing one is skipped. Voice settings
 * offers a file only when its size and then its SHA-256 match a catalog model (core/models.js).
 */
export const MODELS_SCAN = [
  'for d; do',
  '  case "$d" in "~/"*) d="$HOME/${d#"~/"}";; esac',
  '  [ -d "$d" ] || continue',
  '  find -L "$d" -maxdepth 2 -type f -name "ggml-*.bin" 2>/dev/null | while IFS= read -r f; do',
  '    printf "%s\t%s\n" "$(wc -c <"$f" | tr -d " ")" "$f"',
  '  done',
  'done',
].join("\n");

/** Reads MODELS_SCAN's output into [{ path, bytes }]. */
export function parseScan(stdout) {
  return String(stdout ?? "")
    .split("\n")
    .map((line) => line.match(/^(\d+)\t(.+)$/))
    .filter(Boolean)
    .map(([, bytes, path]) => ({ path, bytes: Number(bytes) }));
}

/** sh -c MODEL_HASH sh <file>: prints the file's SHA-256 (hex). */
export const MODEL_HASH = 'shasum -a 256 "$1" | cut -d" " -f1';

/**
 * sh -c SETUP_STEP sh <status-file> brew <package>...
 * sh -c SETUP_STEP sh <status-file> download <url> <part-file> <file> <bytes> <sha256>
 * One setup step, run detached (DETACH) because it outlasts exec's timeout. Writes its exit code to
 * <status-file> when it ends; its output goes to DETACH's log. A download resumes a partial
 * <part-file>, checks size and SHA-256, and only then renames it to <file>; a <file> already there
 * with the right SHA-256 is kept as it is. TERM (the watchdog, when Herdr quits) ends the running
 * brew or curl too; a later Set up resumes the download.
 */
export const SETUP_STEP = [
  BREW_PATH,
  "HOMEBREW_NO_ENV_HINTS=1; export HOMEBREW_NO_ENV_HINTS",
  // An outdated whisper.cpp may lack whisper-vad-speech-segments; `brew install` upgrades it unless this is set.
  "unset HOMEBREW_NO_INSTALL_UPGRADE",
  'status=$1; kind=$2; shift 2',
  'rm -f "$status"',
  'c=',
  'trap \'[ -n "$c" ] && kill "$c" 2>/dev/null; exit 143\' TERM',
  'if [ "$kind" = brew ]; then',
  '  brew install "$@" & c=$!; wait "$c"; code=$?',
  'else',
  '  url=$1; part=$2; file=$3; bytes=$4; sha=$5',
  '  mkdir -p "$(dirname "$file")"',
  '  code=0',
  // Already there (a model removed from use but kept): nothing to download.
  '  if [ -f "$file" ] && [ "$(shasum -a 256 "$file" | cut -d" " -f1)" = "$sha" ]; then :; else',
  '  size=$(stat -f %z "$part" 2>/dev/null || echo 0)',
  '  if [ "$size" != "$bytes" ]; then curl -fL --retry 3 -sS -C - -o "$part" "$url" & c=$!; wait "$c"; code=$?; fi',
  '  if [ "$code" -eq 0 ]; then',
  '    got=$(shasum -a 256 "$part" | cut -d" " -f1)',
  '    if [ "$got" = "$sha" ]; then mv -f "$part" "$file"; else echo "the download did not match its checksum" >&2; rm -f "$part"; code=4; fi',
  '  fi',
  '  fi',
  'fi',
  'echo "$code" >"$status"',
].join("\n");

/**
 * sh -c SETUP_ATTACH sh <pidfile> <step-file> <step-key>
 * Exit 0 when the setup step named <step-key> is still running (its process is alive and <step-file>
 * names it): a surface adopting a Setup Run then polls that step instead of starting it again.
 * setup.pid is the lock that keeps one Setup Run per data folder.
 */
export const SETUP_ATTACH = [
  'pid=$(cat "$1" 2>/dev/null)',
  'case "$pid" in ""|*[!0-9]*) exit 1;; esac',
  'kill -0 "$pid" 2>/dev/null || exit 1',
  '[ "$(cat "$2" 2>/dev/null)" = "$3" ]',
].join("\n");

/**
 * sh -c SETUP_POLL sh <status-file> <part-file> <pidfile>
 * Waits about a second, then prints `<bytes so far> <exit code, or "running", or "gone">`:
 * "gone" means the step's process ended without writing a status (killed).
 */
export const SETUP_POLL = [
  'sleep 1',
  'size=$(stat -f %z "$2" 2>/dev/null || echo 0)',
  'if [ -s "$1" ]; then echo "$size $(cat "$1")"; exit 0; fi',
  'pid=$(cat "$3" 2>/dev/null)',
  'if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then echo "$size running"; else echo "$size gone"; fi',
].join("\n");

/**
 * The microphone permission, in JXA (`osascript -l JavaScript -e MICROPHONE <mode>`). It runs as
 * Herdr's child, so macOS answers for, and asks on behalf of, Herdr.
 *   status    prints unknown | restricted | denied | granted
 *   request   shows the macOS prompt when the answer is still unknown, waits up to ~3 minutes for
 *             the person, then prints the status as above
 * The status is polled rather than read from the completion handler, which runs on another thread.
 * Since macOS 26, ObjC.import("AVFoundation") no longer exposes $.AVCaptureDevice, so the framework
 * is loaded by path and the class looked up by name; "soun" is AVMediaTypeAudio's value.
 */
export const MICROPHONE = `
ObjC.import("Foundation");
$.NSBundle.bundleWithPath("/System/Library/Frameworks/AVFoundation.framework").load;
const DEVICE = $.NSClassFromString("AVCaptureDevice");
const AUDIO = "soun";
const NAMES = ["unknown", "restricted", "denied", "granted"];
function status() {
  return NAMES[Number(DEVICE.authorizationStatusForMediaType(AUDIO))] || "unknown";
}
function run(argv) {
  if (argv[0] === "request" && status() === "unknown") {
    DEVICE.requestAccessForMediaTypeCompletionHandler(AUDIO, function () {});
    const until = Date.now() + 170000;
    while (status() === "unknown" && Date.now() < until) {
      $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.25));
    }
  }
  return status();
}
`;
