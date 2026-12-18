// Shell and JXA programs the host adapters run with `exec`. Plain data, GPUI-free. Every value
// reaches a script as a positional argument ("$1"), never spliced into script text.

import { ENVELOPE_RATE } from "./level.js";

// Herdr may start without Homebrew on PATH when launched from the desktop; both Homebrew prefixes are tried.
const BREW_PATH = 'PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"; export PATH';

// The watchdog half of DETACH: runs the program with its output in the log, prints its pid, then
// waits until either Herdr (pid $1) or the program is gone, and ends the program if Herdr went
// first. That keeps "quitting Herdr leaves no ffmpeg or whisper-server" true even when close(cx)
// never runs (crash, force quit).
const WATCH = [
  'herdr=$1; log=$2; shift 2',
  '"$@" </dev/null >"$log" 2>&1 &',
  'child=$!',
  'echo "$child"',
  'exec >/dev/null 2>&1',
  'while kill -0 "$herdr" 2>/dev/null && kill -0 "$child" 2>/dev/null; do sleep 1; done',
  'kill -TERM "$child" 2>/dev/null',
].join("\n");

/**
 * sh -c DETACH sh <pidfile> <log> <program> [args...]
 * Starts the program detached (exec cannot stream or kill, so the child must not hold exec's
 * pipes), writes its pid to <pidfile> and prints it. The watched Herdr process is $PPID (exec's
 * parent), or $VOICE_HERDR_PID when another script of ours runs DETACH.
 */
export const DETACH = [
  BREW_PATH,
  'pidfile=$1; log=$2; shift 2',
  'command -v "$1" >/dev/null 2>&1 || { echo "missing $1" >&2; exit 3; }',
  'rm -f "$pidfile"',
  `nohup sh -c '${WATCH}' watch "\${VOICE_HERDR_PID:-$PPID}" "$log" "$@" >"$pidfile" 2>/dev/null </dev/null &`,
  'i=0; while [ ! -s "$pidfile" ] && [ "$i" -lt 150 ]; do sleep 0.02; i=$((i+1)); done',
  'cat "$pidfile"',
].join("\n");

/**
 * sh -c STOP sh <pidfile> <name>
 * Ends the process named in <pidfile> if it still is <name> (a stale pid may belong to someone
 * else now), waits up to 2 s for it to exit, and removes the pid file.
 */
export const STOP = [
  'pidfile=$1; name=$2',
  'pid=$(cat "$pidfile" 2>/dev/null)',
  'case "$pid" in ""|*[!0-9]*) rm -f "$pidfile"; exit 0;; esac',
  'case "$(ps -p "$pid" -o comm= 2>/dev/null)" in *"$name"*) kill -TERM "$pid" 2>/dev/null;; *) rm -f "$pidfile"; exit 0;; esac',
  'i=0; while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 100 ]; do sleep 0.02; i=$((i+1)); done',
  'rm -f "$pidfile"',
].join("\n");

// Shell functions for the Engines on one socket ($sock). `engines` prints the pid of every
// whisper-server whose command line ends with `--host $sock` (another data folder's Engine, or any
// other whisper-server, never matches); `end` sends TERM to the given pids, waits up to 2 s, then
// KILLs what is left. Their watchdogs exit on their own once their child is gone.
const ENGINE_PROCS = [
  'engines() {',
  '  ps -axo pid=,args= 2>/dev/null | while read -r p args; do',
  '    case "$args" in *" --host $sock") ;; *) continue;; esac',
  '    case "$(ps -p "$p" -o comm= 2>/dev/null)" in *whisper-server*) echo "$p";; esac',
  '  done',
  '}',
  'end() {',
  '  [ -n "$1" ] || return 0',
  '  kill -TERM "$@" 2>/dev/null',
  '  i=0; while [ "$i" -lt 100 ]; do',
  '    alive=; for p in "$@"; do kill -0 "$p" 2>/dev/null && alive=1; done',
  '    [ -z "$alive" ] && return 0; sleep 0.02; i=$((i+1))',
  '  done',
  '  kill -KILL "$@" 2>/dev/null; return 0',
  '}',
].join("\n");

/**
 * sh -c ENGINE_START sh <DETACH> <pidfile> <log> <socket> <model> <vad-model>
 * Exit 0 once whisper-server answers on <socket> (starting it when it is not already running),
 * 3 when whisper.cpp or a model is missing, 1 when it does not come up within 30 s.
 *
 * At most one Engine per data folder: starts take turns through a lock directory next to the pid
 * file (two Capsule copies may start at once), a live Engine on the socket is reused even when the
 * pid file is gone (a snapshot restore deletes the data folder, not the process), and every other
 * whisper-server on this socket is ended before a new one starts.
 */
export const ENGINE_START = [
  BREW_PATH,
  'detach=$1; pidfile=$2; log=$3; sock=$4; model=$5; vad=$6',
  'VOICE_HERDR_PID=$PPID; export VOICE_HERDR_PID',
  ENGINE_PROCS,
  'up() { curl -s -o /dev/null --max-time 1 --unix-socket "$sock" http://localhost/; }',
  'ready() { i=0; while [ "$i" -lt 120 ]; do up && exit 0; sleep 0.25; i=$((i+1)); done; exit 1; }',
  // The lock: a directory holding its owner's pid. A dead owner's lock is taken over; so is one
  // whose owner never wrote its pid (it died right after mkdir) after 5 s.
  'lock="$pidfile.lock"; n=0',
  'until mkdir "$lock" 2>/dev/null; do',
  '  owner=$(cat "$lock/pid" 2>/dev/null)',
  '  if { [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; } || { [ -z "$owner" ] && [ "$n" -gt 100 ]; }; then rm -rf "$lock"; continue; fi',
  '  n=$((n+1)); [ "$n" -gt 640 ] && exit 1; sleep 0.05',
  'done',
  'echo $$ >"$lock/pid"',
  "trap 'rm -rf \"$lock\"' EXIT",
  'running=$(engines)',
  'named=$(cat "$pidfile" 2>/dev/null)',
  '[ -n "$named" ] && echo "$running" | grep -qx "$named" || named=',
  'if [ -n "$named" ]; then',
  '  end $(echo "$running" | grep -vx "$named")',
  '  ready',
  'fi',
  // Nobody named, but exactly one Engine answers: adopt it (what a restore leaves behind).
  'if [ "$(echo "$running" | grep -c .)" = 1 ] && up; then echo "$running" >"$pidfile"; exit 0; fi',
  'end $running',
  'command -v whisper-server >/dev/null 2>&1 || { echo "whisper-server is not installed" >&2; exit 3; }',
  '[ -f "$model" ] || { echo "missing model $model" >&2; exit 3; }',
  '[ -f "$vad" ] || { echo "missing VAD model $vad" >&2; exit 3; }',
  'rm -f "$sock"',
  // Silero VAD keeps silence from turning into made-up words; -ac 512 cuts a pass to ~0.6 s;
  // language auto, because forcing one language breaks the other in mixed speech (voice spec).
  'sh -c "$detach" sh "$pidfile" "$log" whisper-server -m "$model" --vad -vm "$vad" -ac 512 -l auto --host "$sock" >/dev/null || exit 1',
  'ready',
].join("\n");

/**
 * sh -c ENGINE_STOP sh <pidfile> <socket>
 * Ends every whisper-server on <socket>, also one the pid file no longer names, and removes the
 * pid file and the socket.
 */
/** sh -c ENGINE_RUNNING sh <socket>: exits 0 while an Engine on <socket> runs (Voice settings). */
export const ENGINE_RUNNING = [
  'sock=$1',
  ENGINE_PROCS,
  '[ -n "$(engines)" ]',
].join("\n");

/**
 * sh -c MODELS_REMOVE sh <model-file>...: deletes the model files and any partial download of
 * them (Voice settings' Remove). Stop the Engine first: it keeps the model open, and an open file
 * holds its disk space until it is closed.
 */
export const MODELS_REMOVE = 'for f; do rm -f "$f" "$f.part"; done';

export const ENGINE_STOP = [
  'pidfile=$1; sock=$2',
  ENGINE_PROCS,
  'end $(engines)',
  'rm -f "$pidfile" "$sock"',
].join("\n");

/**
 * The transient clipboard Commit, in JXA (`osascript -l JavaScript -e CLIPBOARD <mode> ...`):
 *   write <saved.json> <text-file>   saves every pasteboard item, then writes the text marked
 *                                    org.nspasteboard.TransientType (clipboard managers skip it) and
 *                                    current-host-only (no Universal Clipboard); prints the change count
 *   restore <saved.json> <count>     puts the saved items back, only if the change count is still
 *                                    <count> (nobody copied in between); the first item stays transient
 * The text travels in a file so no argument can be read as an osascript option.
 */
export const CLIPBOARD = `
ObjC.import("AppKit");
ObjC.import("Foundation");
function readText(path) {
  return ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null));
}
function run(argv) {
  const pb = $.NSPasteboard.generalPasteboard;
  const transient = $("org.nspasteboard.TransientType");
  if (argv[0] === "write") {
    const items = [];
    const its = pb.pasteboardItems;
    for (let i = 0; i < its.count; i++) {
      const it = its.objectAtIndex(i);
      const rec = {};
      const types = it.types;
      for (let j = 0; j < types.count; j++) {
        const ty = types.objectAtIndex(j);
        const data = it.dataForType(ty);
        if (data && !data.isNil()) rec[ObjC.unwrap(ty)] = ObjC.unwrap(data.base64EncodedStringWithOptions(0));
      }
      items.push(rec);
    }
    $(JSON.stringify(items)).writeToFileAtomicallyEncodingError(argv[1], true, $.NSUTF8StringEncoding, null);
    pb.prepareForNewContentsWithOptions(1);
    pb.setStringForType($(readText(argv[2])), $.NSPasteboardTypeString);
    pb.setStringForType($(""), transient);
    return String(pb.changeCount);
  }
  if (argv[0] === "restore") {
    if (String(pb.changeCount) !== argv[2]) return "skipped";
    const saved = JSON.parse(readText(argv[1]) || "[]");
    pb.prepareForNewContentsWithOptions(1);
    const objs = [];
    saved.forEach((rec, i) => {
      const it = $.NSPasteboardItem.alloc.init;
      for (const ty of Object.keys(rec)) it.setDataForType($.NSData.alloc.initWithBase64EncodedStringOptions(rec[ty], 0), $(ty));
      if (i === 0) it.setStringForType($(""), transient);
      objs.push(it);
    });
    if (objs.length) pb.writeObjects($(objs));
    return "restored";
  }
  return "usage";
}
`;

// The recording format: raw 16 kHz mono signed 16-bit PCM, so a stretch of it is a byte range.
export const BYTES_PER_SECOND = 16000 * 2;

// The level meter's envelope of a recording (core/level.js), kept next to it.
export const levelFile = (audio) => `${audio}.level`;

/**
 * ffmpeg arguments: raw PCM (BYTES_PER_SECOND) from the macOS default input, or from a clip in real
 * time. Raw, not WAV, because streaming reads the file while it grows and a WAV header only gets its
 * sizes at the end; every packet is flushed so the file is never more than a packet behind.
 * A second output writes the recording's envelope (ENVELOPE_RATE samples a second, about 100 bytes)
 * for the level meter, small enough to read whole on every tick.
 */
export function recorderArgs({ audio, clip = null }) {
  const input = clip ? ["-re", "-i", clip] : ["-f", "avfoundation", "-i", ":default"];
  const envelope = `aformat=channel_layouts=mono,aeval=abs(val(0)),aresample=${ENVELOPE_RATE}`;
  return [
    "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...input,
    "-map", "0:a", "-ac", "1", "-ar", "16000", "-f", "s16le", "-flush_packets", "1", audio,
    "-map", "0:a", "-af", envelope, "-f", "s16le", "-flush_packets", "1", levelFile(audio),
  ];
}

/**
 * sh -c READ sh <audio> <clip> <start-byte> [<stop-byte>]
 * Writes the bytes [start, stop) of a raw recording (stop: everything captured so far) as a WAV
 * clip, and prints the byte where the clip ends. Byte offsets are even (whole samples).
 */
export const READ = [
  BREW_PATH,
  'audio=$1; clip=$2; start=$3; stop=$4',
  'size=$(wc -c <"$audio" 2>/dev/null | tr -d " "); size=$(( ${size:-0} / 2 * 2 ))',
  'if [ -z "$stop" ] || [ "$stop" -gt "$size" ]; then stop=$size; fi',
  'if [ "$stop" -lt "$start" ]; then stop=$start; fi',
  // macOS head refuses a count of 0, so an empty range feeds ffmpeg nothing (an empty clip).
  'if [ "$stop" -gt "$start" ]; then tail -c +$((start + 1)) "$audio" | head -c $((stop - start)); fi |',
  '  ffmpeg -hide_banner -loglevel error -nostdin -y -f s16le -ar 16000 -ac 1 -i pipe:0 "$clip" || exit 1',
  'echo "$stop"',
].join("\n");

/**
 * sh -c SPEECH sh <vad-model> <clip>
 * Prints Silero VAD's speech stretches in the clip, one "Speech segment N: start = <cs>, end = <cs>"
 * line each (centiseconds). A clip under 0.05 s prints nothing (the tool refuses empty audio);
 * exit 3 when whisper.cpp's VAD tool is missing.
 */
export const SPEECH = [
  BREW_PATH,
  'model=$1; clip=$2',
  'command -v whisper-vad-speech-segments >/dev/null 2>&1 || { echo "whisper-vad-speech-segments is not installed" >&2; exit 3; }',
  '[ "$(wc -c <"$clip" | tr -d " ")" -gt 1678 ] || exit 0',
  'exec whisper-vad-speech-segments -np -vm "$model" -f "$clip" 2>/dev/null',
].join("\n");

/** Speech stretches, in seconds, from SPEECH's output. */
export function parseSpeech(stdout) {
  return [...String(stdout).matchAll(/start\s*=\s*([\d.]+),\s*end\s*=\s*([\d.]+)/g)].map((m) => ({
    start: Number(m[1]) / 100,
    end: Number(m[2]) / 100,
  }));
}

/** curl arguments for one `/inference` pass. The Hint goes as --form-string so a leading @ or < is text. */
export function inferenceArgs({ socket, audio, hint = null }) {
  const args = ["-sS", "--max-time", "60", "--unix-socket", socket, "-F", `file=@${audio}`, "-F", "response_format=json", "-F", "temperature=0"];
  if (hint) args.push("--form-string", `prompt=${hint}`);
  args.push("http://localhost/inference");
  return args;
}

/**
 * sh -c GIT_FACTS sh, run with `exec` in the Target's folder on the Target's machine (macOS or
 * Linux). Prints `branch<TAB>name` (empty when detached), then `status<TAB>…` lines from
 * `git status --porcelain` and `log<TAB>path` lines from the last commits, newest first; prints
 * nothing outside a git work tree. On a Mac without the Command Line Tools, /usr/bin/git would
 * open an install dialog, so it is skipped there unless Homebrew's git exists.
 */
export const GIT_FACTS = [
  BREW_PATH,
  'if [ "$(uname)" = Darwin ] && ! xcode-select -p >/dev/null 2>&1; then',
  '  [ -x /opt/homebrew/bin/git ] || [ -x /usr/local/bin/git ] || exit 0',
  'fi',
  'command -v git >/dev/null 2>&1 || exit 0',
  'git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0',
  "printf 'branch\\t%s\\n' \"$(git symbolic-ref --quiet --short HEAD 2>/dev/null)\"",
  "git -c core.quotepath=off status --porcelain 2>/dev/null | head -n 200 | sed 's/^/status\t/'",
  "git -c core.quotepath=off log -n 15 --name-only --format= 2>/dev/null | head -n 300 | sed 's/^/log\t/'",
  "exit 0",
].join("\n");

/**
 * The script rule's macOS side, in JXA (`osascript -l JavaScript -e TEXT <mode> ...`):
 *   languages                    prints AppleLanguages as JSON, most preferred first
 *   transform <id> <text-file>   prints the file's text through the ICU transform <id>
 *                                ("Hans-Hant" or "Hant-Hans"), via NSString's applyingTransform
 */
export const TEXT = `
ObjC.import("Foundation");
function run(argv) {
  if (argv[0] === "languages") {
    return JSON.stringify(ObjC.deepUnwrap($.NSUserDefaults.standardUserDefaults.arrayForKey("AppleLanguages")) || []);
  }
  if (argv[0] === "transform") {
    const text = $.NSString.stringWithContentsOfFileEncodingError(argv[2], $.NSUTF8StringEncoding, null);
    const out = text.stringByApplyingTransformReverse($(argv[1]), false);
    return out.isNil() ? "" : ObjC.unwrap(out);
  }
  return "usage";
}
`;
