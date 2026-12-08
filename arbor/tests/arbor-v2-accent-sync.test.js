// Arbor v2 — cross-device Workspace Accent identity and dual-channel last-write-wins sync.
// Exercised through the `createArborController(host)` seam with an injected fake host:
// fake Git per (machine, folder), fake local files (CAS writeTextFile), and fake remote
// host files reached only through `exec(..., { on: machine })`.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { SHARED_KEYS } from "../mods/arbor-sidebar/core/storage.js";
import { createDockController } from "../mods/arbor-dock/core/dock-controller.js";
import { resolveToastViewModel } from "../mods/arbor-toast/core/toast-model.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const arborDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const APP_HOME = "/Users/alice/.config/herdr-app";
const SETTINGS_PATH = `${APP_HOME}/settings.json`;
const LOCAL_SIDECAR = "/Users/alice/.config/herdr-core/herdr-works-arbor.json";

// repos: { "<machine|local>:<folder>": { toplevel, commonDir, gitDir, branch, origin } }
function makeWorld({ repos = {}, files = {}, remoteFiles = {}, homes = {}, denyWritesOutside = null } = {}) {
  const localFiles = new Map(Object.entries(files));
  // remote: machine -> Map(path relative to $HOME -> text)
  const remote = new Map(
    Object.entries(remoteFiles).map(([m, f]) => [m, new Map(Object.entries(f))]),
  );
  const offline = new Set();
  const hangWrites = new Set(); // machines whose sidecar CAS write never settles
  const calls = { exec: [], localWrites: [], shared: new Map() };

  function repoFor(machine, cwd) {
    return repos[`${machine ?? "local"}:${cwd}`] ?? null;
  }

  const host = {
    appHome: () => APP_HOME,
    home: () => "/Users/alice",
    async mkdir() {},
    async readTextFile(path, opts) {
      if (opts?.on) throw new Error("remote readTextFile not faked");
      return localFiles.has(path) ? localFiles.get(path) : null;
    },
    async writeTextFile(path, text, expected) {
      if (denyWritesOutside && !path.startsWith(denyWritesOutside)) throw new Error("permission denied");
      const current = localFiles.has(path) ? localFiles.get(path) : null;
      if (current !== expected) throw new Error(`CAS mismatch for ${path}`);
      localFiles.set(path, text);
      calls.localWrites.push(path);
      return null;
    },
    shared: (key) => calls.shared.get(key),
    setShared: (key, value) => calls.shared.set(key, value),
    run() {},
    setAgentOrder() {},
    async exec(cmd, args, opts = {}) {
      calls.exec.push({ cmd, args, opts });
      const machine = opts.on ?? null;
      if (machine && offline.has(machine)) throw new Error("machine unreachable");
      if (cmd === "git") {
        const repo = repoFor(machine, opts.cwd);
        if (!repo) return { code: 128, stdout: "", stderr: "fatal: not a git repository\n" };
        if (args[0] === "rev-parse" && args[1] === "--show-toplevel") {
          return {
            code: 0,
            stdout: `${repo.toplevel}\n\n${repo.commonDir ?? `${repo.toplevel}/.git`}\n${repo.gitDir ?? repo.commonDir ?? `${repo.toplevel}/.git`}\n`,
            stderr: "",
          };
        }
        if (args[0] === "symbolic-ref") return { code: 0, stdout: `${repo.branch ?? "main"}\n`, stderr: "" };
        if (args[0] === "config" && args.includes("remote.origin.url")) {
          return repo.origin
            ? { code: 0, stdout: `${repo.origin}\n`, stderr: "" }
            : { code: 1, stdout: "", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      }
      if (cmd === "sh" && /printf %s "\$HOME"/.test(args[1] ?? "") && !/herdr-works-arbor/.test(args[1])) {
        return { code: 0, stdout: homes[machine ?? "local"] ?? "", stderr: "" };
      }
      if (cmd === "sh") {
        if (machine && hangWrites.has(machine) && /\bmv\b/.test(args[1] ?? "")) return new Promise(() => {});
        return machine ? remoteShell(machine, args) : localShell(args);
      }
      return { code: 127, stdout: "", stderr: "unsupported" };
    },
  };

  // Minimal interpreter for the sidecar read / CAS write scripts Arbor sends to remote hosts.
  function remoteShell(machine, args) {
    if (!remote.has(machine)) remote.set(machine, new Map());
    const fsMap = remote.get(machine);
    const script = args[1] ?? "";
    const rel = ".config/herdr-core/herdr-works-arbor.json";
    if (/herdr-works-arbor\.json/.test(script) && /\bcat\b/.test(script) && !/\bmv\b/.test(script)) {
      return { code: 0, stdout: fsMap.get(rel) ?? "", stderr: "" };
    }
    if (/\bmv\b/.test(script)) {
      const [, , , text, expected] = args; // ["-c", script, "$0", $1, $2]
      const current = (fsMap.get(rel) ?? "").replace(/\n+$/, "");
      if (current !== String(expected ?? "").replace(/\n+$/, "")) {
        return { code: 3, stdout: "", stderr: "stale" };
      }
      fsMap.set(rel, text);
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 127, stdout: "", stderr: "unsupported script" };
  }

  // Local `sh` writer: same script, applied to the local sidecar path.
  function localShell(args) {
    const [, script, , text, expected] = args;
    if (!/\bmv\b/.test(script ?? "")) return { code: 127, stdout: "", stderr: "unsupported" };
    const current = (localFiles.get(LOCAL_SIDECAR) ?? "").replace(/\n+$/, "");
    if (current !== String(expected ?? "").replace(/\n+$/, "")) return { code: 3, stdout: "", stderr: "stale" };
    localFiles.set(LOCAL_SIDECAR, text);
    calls.localWrites.push(LOCAL_SIDECAR);
    return { code: 0, stdout: "", stderr: "" };
  }

  return { host, calls, localFiles, remote, offline, hangWrites };
}

function space(id, folder, { machine = null, active = false } = {}) {
  return {
    id,
    index: 1,
    name: folder.split("/").pop(),
    named: false,
    folder,
    machine,
    branch: null,
    active,
    status: null,
    tabs: [],
  };
}

function snapshotOf(spaces, extra = {}) {
  return {
    home: "/Users/alice",
    now: 1_000_000,
    spaces,
    panes: [],
    agents: [],
    terminals: [],
    machines: [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }],
    window: { platform: "macos", visible: true },
    ...extra,
  };
}

function allWorkspaces(vm) {
  const out = [];
  const walk = (nodes) => {
    for (const n of nodes ?? []) {
      if (n.kind === "workspace") out.push(n);
      walk(n.children);
    }
  };
  for (const m of vm.machines) walk(m.nodes);
  return out;
}

function workspaceAt(vm, machine, folder) {
  return allWorkspaces(vm).find((w) => (w.machine ?? null) === machine && w.folder === folder);
}

async function settle(controller, snap) {
  controller.sync(snap);
  await controller.refreshGit(snap);
  return controller.sync(snap);
}

describe("Arbor v2 — canonical Workspace Accent identity", () => {
  it("resolves the same automatic accent for one Git origin across HTTPS/SSH, .git suffix, $HOME prefix, and local vs remote machine", async () => {
    const { host } = makeWorld({
      repos: {
        "local:/Users/alice/Projects/app": {
          toplevel: "/Users/alice/Projects/app",
          origin: "https://alice:token@GitHub.com:443/acme/app.git/",
        },
        "vps:/home/alice/src/app-clone": {
          toplevel: "/home/alice/src/app-clone",
          origin: "git@github.com:Acme/App.git",
        },
        "vps:/srv/mirror": {
          toplevel: "/srv/mirror",
          origin: "ssh://git@github.com:22/acme/app",
        },
      },
    });
    const controller = createArborController(host);
    const snap = snapshotOf([
      space("s1", "/Users/alice/Projects/app", { active: true }),
      space("s2", "/home/alice/src/app-clone", { machine: "vps" }),
      space("s3", "/srv/mirror", { machine: "vps" }),
    ]);
    const vm = await settle(controller, snap);

    const local = workspaceAt(vm, null, "/Users/alice/Projects/app");
    const clone = workspaceAt(vm, "vps", "/home/alice/src/app-clone");
    const mirror = workspaceAt(vm, "vps", "/srv/mirror");
    // "github.com/acme/app" hashes to indigo in the shared FNV-1a palette.
    assert.equal(local.accentKey, "indigo");
    assert.equal(clone.accentKey, "indigo");
    assert.equal(mirror.accentKey, "indigo");
    assert.equal(local.accentCustom, false);
  });
});

describe("Arbor v2 — path fallback and Branch Group inheritance", () => {
  it("falls back to a ~-relative path without machine prefix for non-Git folders and repos without origin", async () => {
    const { host } = makeWorld({
      repos: {
        "local:/Users/alice/Projects/tool": { toplevel: "/Users/alice/Projects/tool" },
        "vps:/home/alice/Projects/tool": { toplevel: "/home/alice/Projects/tool" },
      },
    });
    const controller = createArborController(host);
    const vm = await settle(
      controller,
      snapshotOf([
        space("s1", "/Users/alice/Projects/notes", { active: true }),
        space("s2", "/home/alice/Projects/notes", { machine: "vps" }),
        space("s3", "/Users/alice/Projects/tool"),
        space("s4", "/home/alice/Projects/tool", { machine: "vps" }),
      ]),
    );
    // "path:~/Projects/notes" -> rose; the old machine-scoped keys hashed to amber vs sky.
    assert.equal(workspaceAt(vm, null, "/Users/alice/Projects/notes").accentKey, "rose");
    assert.equal(workspaceAt(vm, "vps", "/home/alice/Projects/notes").accentKey, "rose");
    const localTool = workspaceAt(vm, null, "/Users/alice/Projects/tool").accentKey;
    assert.equal(workspaceAt(vm, "vps", "/home/alice/Projects/tool").accentKey, localTool);
  });

  it("looks up a remote machine's real $HOME once so non-standard homes still yield the ~-relative identity", async () => {
    const world = makeWorld({ homes: { vps: "/data/u/alice" } });
    const controller = createArborController(world.host);
    const snap = snapshotOf([
      space("s1", "/Users/alice/Projects/notes", { active: true }),
      space("s2", "/data/u/alice/Projects/notes", { machine: "vps" }),
    ]);
    const vm = await settle(controller, snap);
    assert.equal(workspaceAt(vm, "vps", "/data/u/alice/Projects/notes").accentKey, "rose");
    assert.equal(world.calls.shared.get(SHARED_KEYS.REGISTRY).workspaces["vps:/data/u/alice/Projects/notes"].accentIdentity, "path:~/Projects/notes");
    await controller.refreshGit(snap);
    const homeLookups = world.calls.exec.filter((c) => c.cmd === "sh" && /\$HOME/.test(c.args[1]) && c.opts.on === "vps" && !/herdr-works-arbor/.test(c.args[1]));
    assert.equal(homeLookups.length, 1);
    // Display paths are unchanged: only the accent identity uses the looked-up home.
    assert.equal(workspaceAt(vm, "vps", "/data/u/alice/Projects/notes").displayPath, "/data/u/alice/Projects/notes");
  });

  it("gives linked-worktree Branch Groups their main Workspace's automatic and custom accent", async () => {
    const { host } = makeWorld({
      repos: {
        "local:/Users/alice/Projects/app": { toplevel: "/Users/alice/Projects/app", branch: "main" },
        "local:/Users/alice/.worktrees/app-feat": {
          toplevel: "/Users/alice/.worktrees/app-feat",
          commonDir: "/Users/alice/Projects/app/.git",
          gitDir: "/Users/alice/Projects/app/.git/worktrees/app-feat",
          branch: "feat/x",
        },
      },
    });
    const controller = createArborController(host);
    const snap = snapshotOf([
      space("s1", "/Users/alice/Projects/app", { active: true }),
      space("s2", "/Users/alice/.worktrees/app-feat"),
    ]);
    const vm = await settle(controller, snap);
    const ws = workspaceAt(vm, null, "/Users/alice/Projects/app");
    // No origin: identity is the main root "path:~/Projects/app" -> teal, never the worktree path.
    assert.equal(ws.accentKey, "teal");
    assert.equal(ws.branchGroups.length, 2);
    for (const bg of ws.branchGroups) assert.equal(bg.accentKey, "teal");

    controller.setWorkspaceColor(ws.key, "amber");
    const vm2 = controller.sync(snap);
    const ws2 = workspaceAt(vm2, null, "/Users/alice/Projects/app");
    assert.equal(ws2.accentKey, "amber");
    for (const bg of ws2.branchGroups) {
      assert.equal(bg.accentKey, "amber");
      assert.equal(bg.accentCustom, true);
    }
  });
});

const SETTINGS_BEFORE = `{
  "zoom": 1.25,
  "sounds": { "enabled": true },
  "theme": "graphite"
}
`;
const SIDECAR_REL = ".config/herdr-core/herdr-works-arbor.json";

describe("Arbor v2 — dual-channel manual accent writes", () => {
  it("writes { color, updatedAt } to the target host sidecar and settings.json (CAS, sibling keys byte-preserved), then a null tombstone on Auto", async () => {
    const world = makeWorld({
      repos: {
        "vps:/home/alice/src/app": { toplevel: "/home/alice/src/app", origin: "git@github.com:acme/app.git" },
      },
      files: { [SETTINGS_PATH]: SETTINGS_BEFORE },
      remoteFiles: { vps: { [SIDECAR_REL]: `{"version":1,"sessionTitles":{"abc":{"title":"Keep me","updatedAt":1}}}` } },
    });
    const controller = createArborController(world.host);
    const snap = snapshotOf([space("s1", "/home/alice/src/app", { machine: "vps", active: true })]);
    const vm = await settle(controller, snap);
    const ws = workspaceAt(vm, "vps", "/home/alice/src/app");

    assert.equal(controller.setWorkspaceColor(ws.key, "coral", { now: 5000 }), true);
    await controller.flushPersistence();

    assert.equal(
      world.localFiles.get(SETTINGS_PATH),
      `{
  "zoom": 1.25,
  "sounds": { "enabled": true },
  "theme": "graphite",
  "herdr-works.arbor.workspaceColors": {
    "github.com/acme/app": {
      "color": "coral",
      "updatedAt": 5000
    }
  }
}
`,
    );
    const sidecar = JSON.parse(world.remote.get("vps").get(SIDECAR_REL));
    assert.deepEqual(sidecar.workspaceColors, { "github.com/acme/app": { color: "coral", updatedAt: 5000 } });
    assert.deepEqual(sidecar.sessionTitles, { abc: { title: "Keep me", updatedAt: 1 } });
    // The target host is vps: the local sidecar is untouched.
    assert.equal(world.localFiles.has(LOCAL_SIDECAR), false);
    assert.equal(workspaceAt(controller.sync(snap), "vps", "/home/alice/src/app").accentKey, "coral");

    assert.equal(controller.setWorkspaceColor(ws.key, null, { now: 6000 }), true);
    await controller.flushPersistence();
    const settings = JSON.parse(world.localFiles.get(SETTINGS_PATH));
    assert.deepEqual(settings["herdr-works.arbor.workspaceColors"], {
      "github.com/acme/app": { color: null, updatedAt: 6000 },
    });
    assert.equal(settings.theme, "graphite");
    assert.deepEqual(
      JSON.parse(world.remote.get("vps").get(SIDECAR_REL)).workspaceColors["github.com/acme/app"],
      { color: null, updatedAt: 6000 },
    );
    const reset = workspaceAt(controller.sync(snap), "vps", "/home/alice/src/app");
    assert.equal(reset.accentKey, "indigo");
    assert.equal(reset.accentCustom, false);
  });

  it("writes a local Workspace's override to the local sidecar via CAS writeTextFile", async () => {
    const world = makeWorld({ files: { [SETTINGS_PATH]: SETTINGS_BEFORE } });
    const controller = createArborController(world.host);
    const vm = await settle(controller, snapshotOf([space("s1", "/Users/alice/Projects/notes", { active: true })]));
    controller.setWorkspaceColor(workspaceAt(vm, null, "/Users/alice/Projects/notes").key, "sky", { now: 7000 });
    await controller.flushPersistence();
    assert.deepEqual(JSON.parse(world.localFiles.get(LOCAL_SIDECAR)), {
      version: 1,
      workspaceColors: { "path:~/Projects/notes": { color: "sky", updatedAt: 7000 } },
    });
    assert.equal(world.calls.exec.some((c) => c.cmd === "sh"), false);
  });

  it("falls back to a local sh writer when Herdr refuses writeTextFile outside its app home", async () => {
    const world = makeWorld({ files: { [SETTINGS_PATH]: SETTINGS_BEFORE }, denyWritesOutside: APP_HOME });
    const controller = createArborController(world.host);
    const vm = await settle(controller, snapshotOf([space("s1", "/Users/alice/Projects/notes", { active: true })]));
    controller.setWorkspaceColor(workspaceAt(vm, null, "/Users/alice/Projects/notes").key, "sky", { now: 7000 });
    await controller.flushPersistence();
    assert.deepEqual(JSON.parse(world.localFiles.get(LOCAL_SIDECAR)).workspaceColors, {
      "path:~/Projects/notes": { color: "sky", updatedAt: 7000 },
    });
    const localSh = world.calls.exec.find((c) => c.cmd === "sh" && /herdr-works-arbor/.test(c.args[1]) && !c.opts.on);
    assert.ok(localSh, "expected a local sh sidecar write");
  });

  it("never touches settings.json or sidecars while checking (read-only)", async () => {
    const world = makeWorld({ files: { [SETTINGS_PATH]: SETTINGS_BEFORE } });
    const controller = createArborController(world.host, { storageOptions: { readOnly: true } });
    const vm = await settle(controller, snapshotOf([space("s1", "/Users/alice/Projects/notes", { active: true })]));
    controller.setWorkspaceColor(workspaceAt(vm, null, "/Users/alice/Projects/notes").key, "sky", { now: 7000 });
    await controller.flushPersistence();
    await controller.refreshWorkspaceColors(snapshotOf([]));
    assert.deepEqual(world.calls.localWrites, []);
    assert.equal(world.localFiles.get(SETTINGS_PATH), SETTINGS_BEFORE);
  });
});

describe("Arbor v2 — last-write-wins refresh across sidecar, settings.json, and cache", () => {
  const ID = "github.com/acme/app";
  const settingsWith = (record) =>
    `{\n  "zoom": 1,\n  "herdr-works.arbor.workspaceColors": ${JSON.stringify({ [ID]: record })}\n}\n`;
  const sidecarWith = (record) => JSON.stringify({ version: 1, workspaceColors: { [ID]: record } });

  async function setup({ settings, sidecar, offline = false }) {
    const world = makeWorld({
      repos: { "vps:/home/alice/src/app": { toplevel: "/home/alice/src/app", origin: "https://github.com/acme/app" } },
      files: { [SETTINGS_PATH]: settings },
      remoteFiles: { vps: { [SIDECAR_REL]: sidecar } },
    });
    const controller = createArborController(world.host);
    const machines = [{ name: null, layout: "ready" }, { name: "vps", layout: offline ? "loading" : "ready" }];
    const snap = snapshotOf([space("s1", "/home/alice/src/app", { machine: "vps", active: true })], { machines });
    controller.sync(snap);
    await controller.refreshGit(snapshotOf(snap.spaces));
    controller.sync(snap);
    return { world, controller, snap };
  }

  it("an Auto tombstone newer than every custom color wins and is written back to the stale sidecar", async () => {
    const { world, controller, snap } = await setup({
      settings: settingsWith({ color: null, updatedAt: 9000 }),
      sidecar: sidecarWith({ color: "rose", updatedAt: 7000 }),
    });
    assert.equal(await controller.refreshWorkspaceColors(snap), true);
    const ws = workspaceAt(controller.sync(snap), "vps", "/home/alice/src/app");
    assert.equal(ws.accentKey, "indigo");
    assert.equal(ws.accentCustom, false);
    assert.deepEqual(JSON.parse(world.remote.get("vps").get(SIDECAR_REL)).workspaceColors[ID], {
      color: null,
      updatedAt: 9000,
    });
    assert.equal(world.localFiles.get(SETTINGS_PATH), settingsWith({ color: null, updatedAt: 9000 }));
    // The cache is shared with sibling mods through herdr-works.arbor.registry.
    assert.deepEqual(world.calls.shared.get(SHARED_KEYS.REGISTRY).workspaceColors[ID], { color: null, updatedAt: 9000 });
  });

  it("a stale tombstone never resurrects Auto over a newer custom color; settings.json receives the newer record", async () => {
    const { world, controller, snap } = await setup({
      settings: settingsWith({ color: null, updatedAt: 3000 }),
      sidecar: sidecarWith({ color: "rose", updatedAt: 7000 }),
    });
    await controller.refreshWorkspaceColors(snap);
    const ws = workspaceAt(controller.sync(snap), "vps", "/home/alice/src/app");
    assert.equal(ws.accentKey, "rose");
    assert.equal(ws.accentCustom, true);
    assert.equal(world.localFiles.get(SETTINGS_PATH), `{\n  "zoom": 1,\n  "herdr-works.arbor.workspaceColors": {\n    "${ID}": {\n      "color": "rose",\n      "updatedAt": 7000\n    }\n  }\n}\n`);
  });

  it("defers the sidecar write while the target host is offline and delivers it on the next connected refresh", async () => {
    const { world, controller, snap } = await setup({
      settings: settingsWith({ color: "sky", updatedAt: 1000 }),
      sidecar: sidecarWith({ color: "sky", updatedAt: 1000 }),
      offline: true,
    });
    controller.setWorkspaceColor(`vps:/home/alice/src/app`, "emerald", { now: 8000 });
    await controller.flushPersistence();
    assert.equal(world.calls.exec.some((c) => c.cmd === "sh" && /herdr-works-arbor/.test(c.args[1])), false);
    assert.deepEqual(JSON.parse(world.localFiles.get(SETTINGS_PATH))["herdr-works.arbor.workspaceColors"][ID], {
      color: "emerald",
      updatedAt: 8000,
    });

    const online = { ...snap, machines: [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }] };
    controller.sync(online);
    await controller.refreshWorkspaceColors(online);
    assert.deepEqual(JSON.parse(world.remote.get("vps").get(SIDECAR_REL)).workspaceColors[ID], {
      color: "emerald",
      updatedAt: 8000,
    });
  });
});

describe("Arbor v2 — close() flush stays inside the quit budget (review S1)", () => {
  it("resolves an isolated flush promptly while a remote sidecar write hangs, still writing local records", async () => {
    const world = makeWorld({
      repos: { "vps:/home/alice/src/app": { toplevel: "/home/alice/src/app", origin: "https://github.com/acme/app" } },
      files: { [SETTINGS_PATH]: SETTINGS_BEFORE },
    });
    world.hangWrites.add("vps");
    const controller = createArborController(world.host);
    const snap = snapshotOf([
      space("s1", "/home/alice/src/app", { machine: "vps", active: true }),
      space("s2", "/Users/alice/Projects/notes"),
    ]);
    const vm = await settle(controller, snap);
    controller.setWorkspaceColor(workspaceAt(vm, "vps", "/home/alice/src/app").key, "coral", { now: 5000 });
    // Let the remote CAS write start (and hang) before the local pick.
    await new Promise((r) => setTimeout(r, 10));
    controller.setWorkspaceColor(workspaceAt(vm, null, "/Users/alice/Projects/notes").key, "sky", { now: 6000 });

    const started = Date.now();
    const outcome = await Promise.race([
      controller.flushPersistence({ isolated: true }).then(() => "flushed"),
      new Promise((r) => setTimeout(() => r("timed-out"), 400)),
    ]);
    assert.equal(outcome, "flushed");
    assert.ok(Date.now() - started <= 250, `close flush took ${Date.now() - started} ms`);
    assert.deepEqual(JSON.parse(world.localFiles.get(SETTINGS_PATH))["herdr-works.arbor.workspaceColors"]["path:~/Projects/notes"], {
      color: "sky",
      updatedAt: 6000,
    });
  });
  it("caps the isolated flush at the caller's deadline when a local write hangs", async () => {
    const world = makeWorld({ files: { [SETTINGS_PATH]: SETTINGS_BEFORE } });
    const controller = createArborController(world.host);
    const vm = await settle(controller, snapshotOf([space("s1", "/Users/alice/Projects/notes", { active: true })]));
    world.host.writeTextFile = () => new Promise(() => {});
    controller.setWorkspaceColor(workspaceAt(vm, null, "/Users/alice/Projects/notes").key, "sky", { now: 6000 });
    const deadline = new Promise((r) => setTimeout(r, 60));
    const outcome = await Promise.race([
      controller.flushPersistence({ isolated: true, deadline }).then(() => "flushed"),
      new Promise((r) => setTimeout(() => r("timed-out"), 400)),
    ]);
    assert.equal(outcome, "flushed");
  });
});

describe("Arbor v2 — bounded refresh", () => {
  it("coalesces bursts of refreshes into one settings.json read and one sidecar read per host", async () => {
    const world = makeWorld({ files: { [SETTINGS_PATH]: SETTINGS_BEFORE } });
    let settingsReads = 0;
    const read = world.host.readTextFile;
    world.host.readTextFile = async (p, o) => {
      if (p === SETTINGS_PATH) settingsReads += 1;
      return read(p, o);
    };
    const controller = createArborController(world.host);
    const snap = snapshotOf([space("s2", "/home/alice/src/app", { machine: "vps", active: true })]);
    controller.sync(snap);
    await Promise.all([
      controller.refreshWorkspaceColors(snap),
      controller.refreshWorkspaceColors(snap),
      controller.refreshWorkspaceColors(snap),
    ]);
    await controller.refreshWorkspaceColors(snap);
    assert.equal(settingsReads, 1);
    assert.equal(world.calls.exec.filter((c) => c.cmd === "sh" && c.opts.on === "vps").length, 1);
  });
});

describe("Arbor v2 — one identity-home rule across sidebar, dock, and toast (review S3)", () => {
  const FOLDER = "/srv/alice/Projects/notes";
  const KEY = `vps:${FOLDER}`;
  // A dormant remote non-Git Workspace persisted before its accentIdentity settled.
  const registry = {
    version: 1,
    workspaces: { [KEY]: { key: KEY, machine: "vps", folder: FOLDER, name: "notes", lifecycle: "dormant" } },
    workspaceColors: {},
  };

  it("dock pills and toast cards resolve a remote path identity with the $HOME the sidebar learned (herdr-works.arbor.machineHomes)", async () => {
    const world = makeWorld({ homes: { vps: "/srv/alice" } });
    const controller = createArborController(world.host);
    const vm = await settle(controller, snapshotOf([space("s1", FOLDER, { machine: "vps" })]));
    const sidebarAccent = workspaceAt(vm, "vps", FOLDER).accentKey;
    assert.equal(sidebarAccent, "rose"); // path:~/Projects/notes (path:/srv/alice/... would be emerald)
    const machineHomes = world.calls.shared.get(SHARED_KEYS.MACHINE_HOMES);
    assert.deepEqual(machineHomes, { vps: "/srv/alice" });

    const shared = new Map([
      ["herdr-works.arbor.pins", [{ kind: "workspace", key: KEY }]],
      [SHARED_KEYS.MACHINE_HOMES, machineHomes],
    ]);
    const dock = createDockController({
      run() {},
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      readStorage() {},
      writeStorage() {},
    });
    const pills = dock.project({
      home: "/Users/alice",
      window: { platform: "linux" },
      registry,
      spaces: [],
      panes: [],
      agents: [],
    }).pinnedItems;
    assert.equal(pills[0].accentKey, sidebarAccent);

    const toast = resolveToastViewModel(
      { title: "Codex", body: "", level: "info", action: { name: "pane.focus", args: { pane: "vps/p1" } }, overlay: "ov" },
      {
        spaces: [{ id: "vps/s1", name: "notes", named: false, folder: FOLDER, machine: "vps", tabs: [{ id: "vps/tab1", index: 1, name: "1", named: false, active: true }] }],
        panes: [{ pane: "vps/p1", terminal: "vps/t1", tab: "vps/tab1", cwd: FOLDER, status: "done" }],
        agents: [],
        terminals: [],
        registry,
        machineHomes,
      },
    );
    assert.equal(toast.accentKey, sidebarAccent);
  });

  it("refuses a manual pick keyed by an unresolved remote path identity (host $HOME not known yet)", async () => {
    const world = makeWorld({ files: { [SETTINGS_PATH]: SETTINGS_BEFORE } });
    world.offline.add("vps");
    const controller = createArborController(world.host);
    const vm = await settle(controller, snapshotOf([space("s1", FOLDER, { machine: "vps" })]));
    assert.equal(controller.setWorkspaceColor(workspaceAt(vm, "vps", FOLDER).key, "coral", { now: 5000 }), false);
    await controller.flushPersistence();
    assert.equal(world.localFiles.get(SETTINGS_PATH), SETTINGS_BEFORE);
    assert.deepEqual(world.calls.shared.get(SHARED_KEYS.REGISTRY)?.workspaceColors ?? {}, {});
  });
});

describe("Arbor v2 — cross-mod accent parity", () => {
  const ID = "github.com/acme/app";
  const registryDoc = (record) => ({
    version: 1,
    workspaces: {
      "local:/Users/alice/Projects/app": {
        key: "local:/Users/alice/Projects/app",
        machine: null,
        folder: "/Users/alice/Projects/app",
        name: "app",
        lifecycle: "dormant",
        accentIdentity: ID,
      },
      "vps:/home/alice/src/app": {
        key: "vps:/home/alice/src/app",
        machine: "vps",
        folder: "/home/alice/src/app",
        name: "app",
        lifecycle: "dormant",
        accentIdentity: ID,
        accentColor: "rose", // legacy per-workspace color: superseded by any record
      },
    },
    workspaceColors: { [ID]: record },
  });

  function dockPills(record, dockContext = undefined) {
    const shared = new Map([
      [
        "herdr-works.arbor.pins",
        [
          { kind: "workspace", key: "local:/Users/alice/Projects/app" },
          { kind: "workspace", key: "vps:/home/alice/src/app" },
        ],
      ],
    ]);
    const dock = createDockController({
      run() {},
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      readStorage() {},
      writeStorage() {},
    });
    return dock.project({
      home: "/Users/alice",
      window: { platform: "linux" },
      registry: registryDoc(record),
      dockContext,
      spaces: [],
      panes: [],
      agents: [],
    }).pinnedItems;
  }

  it("Focus Dock pills resolve the shared registry's identity + LWW record, even over a stale dockContext", () => {
    const custom = dockPills({ color: "amber", updatedAt: 10 });
    assert.deepEqual(custom.map((p) => [p.accentKey, p.accentCustom]), [["amber", true], ["amber", true]]);

    const staleContext = {
      workspaces: [
        { key: "local:/Users/alice/Projects/app", name: "app", folder: "/Users/alice/Projects/app", machine: null, dormant: true, accentKey: "rose", accentCustom: true },
        { key: "vps:/home/alice/src/app", name: "app", folder: "/home/alice/src/app", machine: "vps", dormant: true, accentKey: "rose", accentCustom: true },
      ],
      sessions: [],
    };
    const reset = dockPills({ color: null, updatedAt: 20 }, staleContext);
    // Auto tombstone: back to the identity hash ("github.com/acme/app" -> indigo).
    assert.deepEqual(reset.map((p) => [p.accentKey, p.accentCustom]), [["indigo", false], ["indigo", false]]);
  });

  it("toast cards resolve the same accent from herdr-works.arbor.registry when dockContext is absent", () => {
    const vm = resolveToastViewModel(
      { title: "Codex", body: "", level: "info", action: { name: "pane.focus", args: { pane: "vps/p1" } }, overlay: "ov" },
      {
        spaces: [{ id: "vps/s1", name: "app", named: false, folder: "/home/alice/src/app", machine: "vps", tabs: [{ id: "vps/tab1", index: 1, name: "1", named: false, active: true }] }],
        panes: [{ pane: "vps/p1", terminal: "vps/t1", tab: "vps/tab1", cwd: "/home/alice/src/app", status: "done" }],
        agents: [],
        terminals: [],
        registry: registryDoc({ color: "emerald", updatedAt: 3 }),
      },
    );
    assert.equal(vm.accentKey, "emerald");
  });

});
