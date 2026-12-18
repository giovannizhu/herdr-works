// The setup check, run under sh against a folder of stand-in programs: Voice counts whisper.cpp as
// installed only when it has both programs the pipeline runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_HASH, MODELS_SCAN, SETUP_INSPECT, SETUP_STEP, parseInspect, parseScan } from "../mods/voice/core/setup-scripts.js";

// The check also looks in Homebrew's two prefixes; on a machine with real programs there, a test of
// their absence cannot hold, so it is skipped.
const PROGRAMS = ["brew", "whisper-server", "whisper-vad-speech-segments", "ffmpeg"];
const hostHasPrograms = ["/opt/homebrew/bin", "/usr/local/bin"].some((dir) => PROGRAMS.some((p) => existsSync(join(dir, p))));
const absence = { skip: hostHasPrograms && "Homebrew programs are installed on this machine" };

function inspect({ programs = [], files = [] }) {
  const dir = mkdtempSync(join(tmpdir(), "voice-setup-"));
  try {
    for (const name of programs) {
      writeFileSync(join(dir, name), "#!/bin/sh\nexit 0\n");
      chmodSync(join(dir, name), 0o755);
    }
    for (const name of files) writeFileSync(join(dir, name), "");
    const stdout = execFileSync("/bin/sh", ["-c", SETUP_INSPECT, "sh", join(dir, "model.bin"), join(dir, "vad.bin")], {
      env: { PATH: dir },
      encoding: "utf8",
    });
    return parseInspect(stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a Mac with everything in place needs no setup step", () => {
  const have = inspect({
    programs: ["brew", "whisper-server", "whisper-vad-speech-segments", "ffmpeg"],
    files: ["model.bin", "vad.bin"],
  });
  assert.deepEqual(have, { brew: true, whisper: true, ffmpeg: true, model: true, vad: true });
});

test("whisper-server without whisper-vad-speech-segments (an older whisper.cpp) counts as missing", absence, () => {
  const have = inspect({ programs: ["brew", "whisper-server", "ffmpeg"], files: ["model.bin", "vad.bin"] });
  assert.equal(have.whisper, false);
  assert.equal(have.ffmpeg, true);
});

test("the VAD tool alone is not whisper.cpp either", absence, () => {
  assert.equal(inspect({ programs: ["whisper-vad-speech-segments"] }).whisper, false);
});

test("a fresh Mac has nothing, and missing models are reported one by one", absence, () => {
  assert.deepEqual(inspect({}), { brew: false, whisper: false, ffmpeg: false, model: false, vad: false });
  assert.deepEqual(inspect({ files: ["vad.bin"] }), { brew: false, whisper: false, ffmpeg: false, model: false, vad: true });
});

test("the model scan lists ggml files and their sizes in the places given, home-relative ones too", () => {
  const home = mkdtempSync(join(tmpdir(), "voice-scan-"));
  try {
    mkdirSync(join(home, ".cache/whisper"), { recursive: true });
    mkdirSync(join(home, "share"), { recursive: true });
    writeFileSync(join(home, ".cache/whisper/ggml-small-q5_1.bin"), "x".repeat(12));
    writeFileSync(join(home, ".cache/whisper/notes.txt"), "not a model");
    writeFileSync(join(home, "share/ggml-base en.bin"), "x".repeat(3));
    const stdout = execFileSync("/bin/sh", ["-c", MODELS_SCAN, "sh", "~/.cache/whisper", join(home, "share"), "~/missing"], {
      env: { PATH: "/usr/bin:/bin", HOME: home },
      encoding: "utf8",
    });
    assert.deepEqual(parseScan(stdout).sort((a, b) => a.bytes - b.bytes), [
      { path: join(home, "share/ggml-base en.bin"), bytes: 3 },
      { path: join(home, ".cache/whisper/ggml-small-q5_1.bin"), bytes: 12 },
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the model hash prints a file's SHA-256", () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-hash-"));
  try {
    writeFileSync(join(dir, "ggml-x.bin"), "abc");
    const stdout = execFileSync("/bin/sh", ["-c", MODEL_HASH, "sh", join(dir, "ggml-x.bin")], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" });
    assert.equal(stdout.trim(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a model download already in place with the right SHA-256 downloads nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-step-"));
  try {
    // A curl that fails loudly: the step must not reach it.
    writeFileSync(join(dir, "curl"), "#!/bin/sh\necho curl was called >&2\nexit 7\n");
    chmodSync(join(dir, "curl"), 0o755);
    writeFileSync(join(dir, "ggml-x.bin"), "abc");
    const sha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    const args = ["download", "https://example.invalid/x", join(dir, "ggml-x.bin.part"), join(dir, "ggml-x.bin"), "3", sha];
    execFileSync("/bin/sh", ["-c", SETUP_STEP, "sh", join(dir, "status"), ...args], { env: { PATH: `${dir}:/usr/bin:/bin` }, encoding: "utf8" });
    assert.equal(readFileSync(join(dir, "status"), "utf8").trim(), "0");
    assert.equal(readFileSync(join(dir, "ggml-x.bin"), "utf8"), "abc");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
