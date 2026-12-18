// The Engine's start and stop scripts (core/host-scripts.js), run for real under sh against a fake
// whisper-server: a tiny HTTP server on the Unix socket given after --host. At most one Engine per
// data folder may ever run, whatever lost track of the last one (a snapshot restore that deleted the
// pid file, two Capsule copies starting at once, a stop that timed out).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DETACH, ENGINE_RUNNING, ENGINE_START, ENGINE_STOP, MODELS_REMOVE } from "../mods/voice/core/host-scripts.js";

const run = promisify(execFile);

// A shell script, so the process is named whisper-server (as the real binary is); it serves HTTP
// on the socket after --host through a node child, and ends that child when it is ended.
const FAKE_SERVER = `#!/bin/sh
for arg; do sock=$arg; done
rm -f "$sock"
"${process.execPath}" -e 'require("http").createServer((q, r) => r.end("ok")).listen(process.argv[1])' "$sock" &
child=$!
trap 'kill "$child"; exit 0' TERM INT
wait
`;

function world() {
  const dir = mkdtempSync(join(tmpdir(), "voice-engine-"));
  const bin = join(dir, "bin");
  execFileSync("mkdir", ["-p", bin]);
  writeFileSync(join(bin, "whisper-server"), FAKE_SERVER);
  chmodSync(join(bin, "whisper-server"), 0o755);
  writeFileSync(join(dir, "model.bin"), "");
  writeFileSync(join(dir, "vad.bin"), "");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const at = (name) => join(dir, name);
  const sock = at("engine.sock");
  const start = () =>
    run("sh", ["-c", ENGINE_START, "sh", DETACH, at("engine.pid"), at("engine.log"), sock, at("model.bin"), at("vad.bin")], { env, timeout: 40_000 });
  const stop = () => run("sh", ["-c", ENGINE_STOP, "sh", at("engine.pid"), sock], { env, timeout: 10_000 });
  const running = () => run("sh", ["-c", ENGINE_RUNNING, "sh", sock], { env }).then(() => true, () => false);
  const removeModels = () => run("sh", ["-c", MODELS_REMOVE, "sh", at("model.bin"), at("vad.bin")], { env });
  return { dir, sock, at, start, stop, running, removeModels, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// Live whisper-server processes listening on `sock` (the process table, as a person would check it).
function engines(sock) {
  const out = execFileSync("ps", ["-axo", "pid=,comm=,args="], { encoding: "utf8" });
  return out
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\S+)\s+(.*)$/))
    .filter((m) => m && m[2].endsWith("whisper-server") && m[3].endsWith(` --host ${sock}`))
    .map((m) => Number(m[1]));
}

async function settle(sock, count) {
  for (let i = 0; i < 50 && engines(sock).length !== count; i++) await new Promise((r) => setTimeout(r, 100));
  return engines(sock);
}

test("a second start after the pid file was lost reuses the running Engine", async (t) => {
  const w = world();
  t.after(async () => { await w.stop().catch(() => {}); w.cleanup(); });

  await w.start();
  const [first] = engines(w.sock);
  rmSync(w.at("engine.pid"));
  await w.start();

  assert.deepEqual(await settle(w.sock, 1), [first]);
});

test("two starts at once leave exactly one Engine", async (t) => {
  const w = world();
  t.after(async () => { await w.stop().catch(() => {}); w.cleanup(); });

  await Promise.all([w.start(), w.start(), w.start()]);

  assert.equal((await settle(w.sock, 1)).length, 1);
});

test("a start ends a stray Engine on our socket that no longer answers, and leaves other sockets alone", async (t) => {
  const w = world();
  const other = world();
  t.after(async () => {
    await w.stop().catch(() => {});
    await other.stop().catch(() => {});
    w.cleanup();
    other.cleanup();
  });

  await other.start();
  await w.start();
  const [stray] = engines(w.sock);
  // What a restore leaves: the Engine still runs, but its pid file and socket file are gone.
  rmSync(w.at("engine.pid"));
  rmSync(w.sock);
  await w.start();

  const now = await settle(w.sock, 1);
  assert.equal(now.length, 1);
  assert.notEqual(now[0], stray);
  assert.equal(engines(other.sock).length, 1);
});

test("stop ends every Engine on our socket, even one the pid file does not name", async (t) => {
  const w = world();
  t.after(() => w.cleanup());

  await w.start();
  rmSync(w.at("engine.pid"));
  await w.stop();

  assert.deepEqual(await settle(w.sock, 0), []);
});

test("Voice settings see whether the Engine runs, and removing the models after a stop deletes them and their partial downloads", async (t) => {
  const w = world();
  t.after(async () => { await w.stop().catch(() => {}); w.cleanup(); });
  writeFileSync(w.at("model.bin.part"), "half");

  assert.equal(await w.running(), false);
  await w.start();
  assert.equal(await w.running(), true);
  await w.stop();
  assert.equal(await w.running(), false);
  await w.removeModels();

  for (const name of ["model.bin", "vad.bin", "model.bin.part"]) assert.equal(existsSync(w.at(name)), false, name);
});
