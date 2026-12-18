// Arbor v2 — machine-synced dual-layer Session and Session History rename (ADR 0007).
// Exercised through the `createArborController(host)` seam. The fake host runs the real
// `sh` / `python3` scripts Arbor sends, against throwaway per-machine $HOME folders, so the
// assertions read the files a real host would end up with:
//   - Layer 1: `tab.rename` / `pane.rename`, `hc label`, `~/.config/herdr-core/herdr-works-arbor.json`
//   - Layer 2: Claude `custom-title` JSONL, `~/.codex/session_index.jsonl`, Antigravity annotations.

import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { claudeProjectDir } from "./support/claude-fixtures.js";

const tmpRoots = [];
after(() => {
  for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

// machines: list of remote machine names. Every machine (and local) gets its own $HOME.
function makeWorld({ machines = ["vps"], python = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "arbor-rename-"));
  tmpRoots.push(root);
  const homes = { local: path.join(root, "local") };
  for (const m of machines) homes[m] = path.join(root, m);
  for (const dir of Object.values(homes)) fs.mkdirSync(dir, { recursive: true });
  const calls = { run: [], hc: [], exec: [], shared: new Map() };
  const homeOf = (machine) => homes[machine ?? "local"];

  const host = {
    appHome: () => path.join(homes.local, ".config/herdr-app"),
    home: () => homes.local,
    async mkdir(dir, opts) {
      fs.mkdirSync(dir, opts);
    },
    async readdir(dir) {
      return fs.readdirSync(dir);
    },
    async readTextFile(file) {
      return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    },
    async writeTextFile(file, text, expected) {
      const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
      if (current !== expected) throw new Error(`CAS mismatch for ${file}`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return null;
    },
    async writeFile(file, text) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    },
    shared: (key) => calls.shared.get(key),
    setShared: (key, value) => calls.shared.set(key, value),
    run(cmd, args) {
      calls.run.push({ cmd, args });
      return null;
    },
    async hc(args) {
      calls.hc.push(args);
      return { code: 0, stdout: "", stderr: "" };
    },
    setAgentOrder() {},
    readStorage: () => undefined,
    writeStorage() {},
    async exec(cmd, args = [], opts = {}) {
      calls.exec.push({ cmd, args, opts });
      if (!python && cmd === "python3") return { code: 127, stdout: "", stderr: "python3: not found" };
      const home = homeOf(opts.on ?? null);
      if (!home) throw new Error(`machine unreachable: ${opts.on}`);
      const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : home;
      const res = spawnSync(cmd, args, {
        cwd,
        env: { PATH: process.env.PATH, HOME: home, LANG: "C.UTF-8" },
        encoding: "utf8",
        timeout: 20000,
      });
      if (res.error) throw res.error;
      return { code: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
    },
  };

  function file(machine, rel) {
    return path.join(homeOf(machine), rel);
  }
  function read(machine, rel) {
    const p = file(machine, rel);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
  }
  function write(machine, rel, text) {
    const p = file(machine, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return p;
  }
  function sidecar(machine) {
    const text = read(machine, ".config/herdr-core/herdr-works-arbor.json");
    return text ? JSON.parse(text) : null;
  }

  return { host, calls, homes, homeOf, file, read, write, sidecar };
}

function agentProgram(key) {
  const names = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity" };
  return { key, name: names[key] ?? key, agent: true };
}

// One space per call; each agent is { tab, pane, address, program, cwd, argv?, title? }.
function liveSnapshot(world, { machine = null, folder, agents = [], extraTabs = [], tabNames = {} }) {
  const spaceId = machine ? `${machine}/s1` : "s1";
  const tabIds = [...new Set([...agents.map((a) => a.tab), ...extraTabs])];
  return {
    home: world.homes.local,
    now: 1_800_000_000_000,
    spaces: [
      {
        id: spaceId,
        index: 1,
        name: path.basename(folder),
        named: false,
        folder,
        machine,
        branch: null,
        active: true,
        tabs: tabIds.map((id, i) => ({
          id,
          index: i + 1,
          name: tabNames[id] ?? agents.find((a) => a.tab === id)?.program ?? "zsh",
          named: Boolean(tabNames[id]),
          active: i === 0,
          status: "idle",
          panes: agents.filter((a) => a.tab === id).length || 1,
        })),
      },
    ],
    panes: agents.map((a) => ({
      pane: a.pane,
      terminal: a.address,
      tab: a.tab,
      title: a.title ?? "",
      name: a.paneName ?? null,
      cwd: a.cwd ?? folder,
      program: agentProgram(a.program),
      status: "idle",
      focused: false,
    })),
    agents: agents.map((a, i) => ({
      address: a.address,
      pane: a.pane,
      space: spaceId,
      tab: a.tab,
      status: "idle",
      app: a.program,
      program: agentProgram(a.program),
      title: a.title ?? "",
      pane_name: a.paneName ?? null,
      seq: i + 1,
      focused: false,
    })),
    terminals: agents.map((a) => ({
      address: a.address,
      argv: a.argv ?? ["/bin/zsh", "-lic", '"$@"; exec "$0" -li', "/bin/zsh", a.program],
      cwd: a.cwd ?? folder,
      state: "running",
      ...(a.pid ? { foreground: { pid: a.pid, name: a.program, argv: a.argv ?? [a.program], cwd: a.cwd ?? folder } } : {}),
    })),
    machines: [{ name: null, layout: "ready" }, ...(machine ? [{ name: machine, layout: "ready" }] : [])],
    remoteMachines: machine ? [{ name: machine, state: "connected" }] : [],
    window: { platform: "macos", visible: true },
  };
}

function allSessions(vm) {
  const out = [];
  const walk = (nodes) => {
    for (const n of nodes ?? []) {
      if (n.kind === "directory-group") walk(n.children);
      else if (n.kind === "workspace") {
        for (const s of n.sessions ?? []) out.push(s);
        for (const bg of n.branchGroups ?? []) out.push(...(bg.sessions ?? []));
      }
    }
  };
  for (const m of vm.machines) walk(m.nodes);
  return out;
}

describe("Arbor v2 — live Session rename, Layer 1 (herdr-core + host sidecar)", () => {
  it("renames a local Session tab, labels its terminal, and records the title in the local host sidecar", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "proj");
    const snap = liveSnapshot(world, {
      folder,
      agents: [{ tab: "tb1", pane: "p1", address: "t1", program: "claude" }],
    });
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap))[0];

    const result = await controller.renameSession({ session, title: "Fix login flow", snapshot: snap });

    assert.deepEqual(world.calls.run, [{ cmd: "tab.rename", args: { id: "tb1", name: "Fix login flow" } }]);
    assert.deepEqual(world.calls.hc, [["label", "t1", "herdr-works.arbor.title=Fix login flow"]]);
    const doc = world.sidecar(null);
    const records = Object.values(doc.sessionTitles);
    assert.ok(records.length >= 1);
    for (const rec of records) {
      assert.equal(rec.title, "Fix login flow");
      assert.equal(rec.updatedAt, snap.now);
    }
    assert.equal(result.layer1, true);
  });
});

describe("Arbor v2 — split-pane agent rename on a remote machine", () => {
  it("dispatches pane.rename, labels the remote terminal, writes the remote sidecar, and the pane name wins over the live terminal title", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.vps, "api");
    const agents = [
      { tab: "vps/tb1", pane: "vps/p1", address: "vps/t1", program: "claude", title: "✳ Refactor auth" },
      { tab: "vps/tb1", pane: "vps/p2", address: "vps/t2", program: "codex", title: "Write tests" },
    ];
    const snap = liveSnapshot(world, { machine: "vps", folder, agents });
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap))[0];
    const split = session.splitAgents.find((sa) => sa.paneId === "vps/p2");

    await controller.renameSession({ session: split, title: "Codex reviewer", snapshot: snap });

    assert.deepEqual(world.calls.run, [{ cmd: "pane.rename", args: { pane: "vps/p2", name: "Codex reviewer" } }]);
    assert.deepEqual(world.calls.hc, [["label", "vps/t2", "herdr-works.arbor.title=Codex reviewer"]]);
    assert.equal(world.sidecar(null), null, "the local sidecar is untouched");
    const remoteTitles = Object.values(world.sidecar("vps").sessionTitles);
    assert.ok(remoteTitles.length >= 1);
    assert.ok(remoteTitles.every((r) => r.title === "Codex reviewer"));

    // herdr-core now reports the pane name; it must beat the agent's own terminal title.
    const renamed = structuredClone(snap);
    renamed.panes.find((p) => p.pane === "vps/p2").name = "Codex reviewer";
    renamed.agents.find((a) => a.pane === "vps/p2").pane_name = "Codex reviewer";
    const after = allSessions(controller.project(renamed))[0];
    assert.equal(after.splitAgents.find((sa) => sa.paneId === "vps/p2").title, "Codex reviewer");
    assert.equal(after.splitAgents.find((sa) => sa.paneId === "vps/p1").title, "Refactor auth");
  });
});

describe("Arbor v2 — an explicit rename always wins, even when it equals the program name (review P3)", () => {
  it("keeps a pane.rename name equal to the program name over the agent's terminal title", () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "api");
    const agents = [
      { tab: "tb1", pane: "p1", address: "t1", program: "claude", title: "✳ Refactor auth" },
      { tab: "tb1", pane: "p2", address: "t2", program: "codex", title: "Write tests", paneName: "Codex" },
    ];
    const snap = liveSnapshot(world, { folder, agents });
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap))[0];
    assert.equal(session.splitAgents.find((sa) => sa.paneId === "p2").title, "Codex");
  });

  it("shows a tab renamed to its program name, while a launch-time default tab name still yields the live title", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "api");
    const agents = [{ tab: "tb1", pane: "p1", address: "t1", program: "claude", title: "✳ Refactor auth" }];
    // Quick Launch names new tabs after the agent (tab.new {name}): a default, not a rename.
    const snap = liveSnapshot(world, { folder, agents, tabNames: { tb1: "Claude Code" } });
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap))[0];
    assert.equal(session.title, "Refactor auth");

    await controller.renameSession({ session, title: "Claude Code", snapshot: snap });
    assert.equal(allSessions(controller.project(snap))[0].title, "Claude Code");
  });
});

describe("Arbor v2 — empty title resets to automatic titles", () => {
  it("unnames a resumed Session tab, removes the hc label, and tombstones the sidecar record", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "proj");
    const sid = "11111111-2222-3333-4444-555555555555";
    const snap = liveSnapshot(world, {
      folder,
      // resumeHistorySession opens a named tab; the user later resets it.
      tabNames: { tb1: "Old custom name" },
      agents: [
        {
          tab: "tb1",
          pane: "p1",
          address: "t1",
          program: "claude",
          argv: ["/bin/zsh", "-lic", '"$@"; exec "$0" -li', "/bin/zsh", "claude", "--resume", sid],
        },
      ],
    });
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap))[0];
    assert.equal(session.title, "Old custom name");

    await controller.renameSession({ session, title: "Old custom name", snapshot: { ...snap, now: snap.now - 10 } });
    const result = await controller.renameSession({ session, title: "   ", snapshot: snap });

    assert.deepEqual(world.calls.run.at(-1), { cmd: "tab.rename", args: { id: "tb1", name: "" } });
    assert.deepEqual(world.calls.hc.at(-1), ["label", "t1", "herdr-works.arbor.title="]);
    const titles = world.sidecar(null).sessionTitles;
    assert.deepEqual(titles[`resume:claude:${sid}`], { title: null, updatedAt: snap.now });
    assert.equal(result.title, "");
  });
});

function claudeTranscript(world, machine, cwd, sid, { prompt = "Initial prompt text", ts = "2027-01-15T08:00:00.000Z" } = {}) {
  const rel = `.claude/projects/${claudeProjectDir(cwd)}/${sid}.jsonl`;
  const lines = [
    { type: "user", sessionId: sid, cwd, gitBranch: "main", timestamp: ts, message: { role: "user", content: prompt } },
    { type: "assistant", sessionId: sid, cwd, timestamp: ts, message: { role: "assistant", content: "ok" } },
  ];
  world.write(machine, rel, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return rel;
}

function jsonLines(text) {
  return (text ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

describe("Arbor v2 — Layer 2 native write-through for live Sessions", () => {
  it("appends a Claude custom-title record on the remote machine when the Session was resumed explicitly", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.vps, "api");
    const sid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const rel = claudeTranscript(world, "vps", folder, sid);
    const snap = liveSnapshot(world, {
      machine: "vps",
      folder,
      agents: [
        { tab: "vps/tb1", pane: "vps/p1", address: "vps/t1", program: "claude", argv: ["claude", "--resume", sid] },
      ],
    });
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap))[0];

    const result = await controller.renameSession({ session, title: "Auth refactor", snapshot: snap });

    assert.equal(result.native, "written");
    assert.equal(result.resumeSessionId, sid);
    assert.deepEqual(jsonLines(world.read("vps", rel)).at(-1), {
      type: "custom-title",
      customTitle: "Auth refactor",
      sessionId: sid,
    });
    const nativeExecs = world.calls.exec.filter((c) => c.cmd === "sh" && /custom|claude/.test(c.args[1]));
    assert.ok(nativeExecs.every((c) => c.opts.on === "vps"));
  });
});

function codexRollout(world, machine, cwd, id, { prompt = "Codex prompt", ts = "2027-01-15T07:00:00.000Z" } = {}) {
  const rel = `.codex/sessions/2027/01/15/rollout-2027-01-15T07-00-00-${id}.jsonl`;
  const lines = [
    { type: "session_meta", timestamp: ts, payload: { id, cwd, timestamp: ts, source: "cli" } },
    { type: "event_msg", timestamp: ts, payload: { type: "user_message", message: prompt } },
  ];
  world.write(machine, rel, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return rel;
}

describe("Arbor v2 — Codex write-through and the collision guard", () => {
  // A real live process stands in for the Codex terminal's foreground process, so Arbor can
  // read its start time on the host (`ps -o etime=`), like a real Session.
  const liveProcs = [];
  after(() => {
    for (const child of liveProcs) child.kill();
  });
  function liveProcess() {
    const child = spawn("sleep", ["60"], { stdio: "ignore" });
    liveProcs.push(child);
    return child.pid;
  }
  const iso = (ms) => new Date(ms).toISOString();

  for (const python of [true, false]) {
    it(`infers the only transcript started after the live Codex process and appends session_index.jsonl (${python ? "python3 scan" : "JS fallback"})`, async () => {
      const world = makeWorld({ python });
      const folder = path.join(world.homes.local, "svc");
      const older = "019a0000-0000-7000-8000-000000000001";
      const newest = "019a0000-0000-7000-8000-000000000002";
      const pid = liveProcess();
      const t0 = Date.now();
      codexRollout(world, null, folder, older, { ts: iso(t0 - 3_600_000) });
      codexRollout(world, null, folder, newest, { ts: iso(t0 + 1500) });
      world.write(null, ".codex/session_index.jsonl", `${JSON.stringify({ id: older, thread_name: "Older", updated_at: iso(t0 - 3_600_000) })}\n`);
      const snap = {
        ...liveSnapshot(world, { folder, agents: [{ tab: "tb1", pane: "p1", address: "t1", program: "codex", pid }] }),
        now: t0 + 60_000,
      };
      const controller = createArborController(world.host);
      const session = allSessions(controller.project(snap))[0];

      const result = await controller.renameSession({ session, title: "Billing worker", snapshot: snap });

      assert.equal(result.native, "written");
      assert.equal(result.resumeSessionId, newest);
      const last = jsonLines(world.read(null, ".codex/session_index.jsonl")).at(-1);
      assert.equal(last.id, newest);
      assert.equal(last.thread_name, "Billing worker");
      assert.equal(Date.parse(last.updated_at), snap.now);
    });
  }

  it("never renames the previous closed conversation for a fresh Codex with no transcript yet (Layer 1 still persists)", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "svc");
    const closed = "019a0000-0000-7000-8000-000000000005";
    const t0 = Date.now();
    codexRollout(world, null, folder, closed, { ts: iso(t0 - 600_000) });
    world.write(null, ".codex/session_index.jsonl", "");
    const pid = liveProcess();
    const snap = {
      ...liveSnapshot(world, { folder, agents: [{ tab: "tb1", pane: "p1", address: "t1", program: "codex", pid }] }),
      now: t0 + 60_000,
    };
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap))[0];

    const result = await controller.renameSession({ session, title: "Fresh work", snapshot: snap });

    assert.equal(result.resumeSessionId, null);
    assert.equal(result.native, "unresolved");
    assert.equal(world.read(null, ".codex/session_index.jsonl"), "");
    assert.deepEqual(world.calls.run, [{ cmd: "tab.rename", args: { id: "tb1", name: "Fresh work" } }]);
    assert.ok(Object.values(world.sidecar(null).sessionTitles).every((r) => r.title === "Fresh work"));
  });

  it("skips Layer 2 when the live start time is unknown or two transcripts started after it", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "svc");
    const t0 = Date.now();
    world.write(null, ".codex/session_index.jsonl", "");
    codexRollout(world, null, folder, "019a0000-0000-7000-8000-000000000006", { ts: iso(t0 + 1000) });
    const controller = createArborController(world.host);

    // No foreground process: the start time cannot be checked.
    const noPid = { ...liveSnapshot(world, { folder, agents: [{ tab: "tb1", pane: "p1", address: "t1", program: "codex" }] }), now: t0 + 60_000 };
    const unknown = await controller.renameSession({ session: allSessions(controller.project(noPid))[0], title: "A", snapshot: noPid });
    assert.equal(unknown.native, "unresolved");

    // Two transcripts started after the process (e.g. `/new`): ambiguous.
    codexRollout(world, null, folder, "019a0000-0000-7000-8000-000000000007", { ts: iso(t0 + 2000) });
    const pid = liveProcess();
    const two = { ...liveSnapshot(world, { folder, agents: [{ tab: "tb1", pane: "p1", address: "t1", program: "codex", pid }] }), now: t0 + 60_000 };
    const ambiguous = await controller.renameSession({ session: allSessions(controller.project(two))[0], title: "B", snapshot: two });
    assert.equal(ambiguous.native, "unresolved");
    assert.equal(world.read(null, ".codex/session_index.jsonl"), "");
  });

  it("skips native write-through when two fresh Codex instances share the folder, but still persists Layer 1", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "svc");
    codexRollout(world, null, folder, "019a0000-0000-7000-8000-000000000003");
    world.write(null, ".codex/session_index.jsonl", "");
    const snap = liveSnapshot(world, {
      folder,
      agents: [
        { tab: "tb1", pane: "p1", address: "t1", program: "codex" },
        { tab: "tb2", pane: "p2", address: "t2", program: "codex" },
      ],
    });
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap)).find((s) => s.tabId === "tb2");

    const result = await controller.renameSession({ session, title: "Second codex", snapshot: snap });

    assert.equal(result.native, "collision");
    assert.equal(result.resumeSessionId, null);
    assert.equal(world.read(null, ".codex/session_index.jsonl"), "");
    assert.deepEqual(world.calls.run, [{ cmd: "tab.rename", args: { id: "tb2", name: "Second codex" } }]);
    assert.deepEqual(world.calls.hc, [["label", "t2", "herdr-works.arbor.title=Second codex"]]);
    assert.ok(Object.values(world.sidecar(null).sessionTitles).every((r) => r.title === "Second codex"));
  });

  it("still writes through for a resumed Codex next to a fresh one in the same folder", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "svc");
    const resumed = "019a0000-0000-7000-8000-000000000004";
    codexRollout(world, null, folder, resumed);
    world.write(null, ".codex/session_index.jsonl", "");
    const snap = liveSnapshot(world, {
      folder,
      agents: [
        { tab: "tb1", pane: "p1", address: "t1", program: "codex", argv: ["codex", "resume", resumed] },
        { tab: "tb2", pane: "p2", address: "t2", program: "codex" },
        { tab: "tb3", pane: "p3", address: "t3", program: "codex" },
      ],
    });
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap)).find((s) => s.tabId === "tb1");

    const result = await controller.renameSession({ session, title: "Resumed codex", snapshot: snap });

    assert.equal(result.native, "written");
    assert.equal(jsonLines(world.read(null, ".codex/session_index.jsonl")).at(-1).id, resumed);
  });
});

function agyHistory(world, machine, cwd, cid, { display = "Agy prompt", timestamp = 1_799_999_000_000 } = {}) {
  const rel = ".gemini/antigravity-cli/history.jsonl";
  const prev = world.read(machine, rel) ?? "";
  world.write(machine, rel, `${prev}${JSON.stringify({ conversationId: cid, workspace: `file://${cwd}`, timestamp, display })}\n`);
}

async function discover(controller, world, { machine = null, folder, key }) {
  return controller.discoverRecentSessions({
    workspaceKey: key,
    folder,
    machine,
    home: machine ? "" : world.homes.local,
    now: 1_800_000_000_000,
  });
}

describe("Arbor v2 — Session History rename and native title readback", () => {
  it("renames an Antigravity conversation via its annotation sidecar, keeps other annotation fields, and resets cleanly", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.vps, "web");
    const cid = "c0ffee00-1111-2222-3333-444444444444";
    agyHistory(world, "vps", folder, cid, { display: "Build the landing page" });
    const annotation = `.gemini/antigravity-cli/annotations/${cid}.pbtxt`;
    world.write("vps", annotation, 'starred: true\ntitle: "Stale"\n');
    const key = `vps:${folder}`;
    const workspace = { key, folder, machine: "vps", name: "web" };
    const controller = createArborController(world.host);

    const entry = (await discover(controller, world, { machine: "vps", folder, key })).find(
      (e) => e.resumeSessionId === cid,
    );
    assert.equal(entry.title, "Stale", "an existing annotation title is read back");

    const result = await controller.renameHistoryEntry({ workspace, entry, title: 'Landing "v2"', now: 1_800_000_000_100 });
    assert.equal(result.native, "written");
    assert.equal(world.read("vps", annotation), 'starred: true\ntitle: "Landing \\"v2\\""\n');
    assert.equal(world.sidecar("vps").sessionTitles[`resume:antigravity:${cid}`].title, 'Landing "v2"');
    assert.equal(controller.getRecentSessions(key, 1_800_000_000_200).find((e) => e.resumeSessionId === cid).title, 'Landing "v2"');

    await controller.renameHistoryEntry({ workspace, entry, title: "", now: 1_800_000_000_300 });
    assert.equal(world.read("vps", annotation), "starred: true\n");
    const reset = (await discover(controller, world, { machine: "vps", folder, key })).find((e) => e.resumeSessionId === cid);
    assert.equal(reset.title, "Build the landing page");
  });

  it("reads Codex session_index.jsonl thread names back into Session History (latest entry wins)", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "svc");
    const id = "019a0000-0000-7000-8000-00000000000a";
    codexRollout(world, null, folder, id, { prompt: "Original codex prompt" });
    world.write(
      null,
      ".codex/session_index.jsonl",
      [
        { id, thread_name: "First name", updated_at: "2027-01-15T07:10:00.000000Z" },
        { id, thread_name: "Second name", updated_at: "2027-01-15T07:20:00.000000Z" },
      ]
        .map((r) => JSON.stringify(r))
        .join("\n") + "\n",
    );
    const controller = createArborController(world.host);
    const entries = await discover(controller, world, { folder, key: `local:${folder}` });
    assert.equal(entries.find((e) => e.resumeSessionId === id).title, "Second name");
  });

  it("renames a Claude Session History entry: transcript custom-title, sidecar, and history agree; reset restores the prompt title", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "proj");
    const sid = "12345678-aaaa-bbbb-cccc-1234567890ab";
    const rel = claudeTranscript(world, null, folder, sid, { prompt: "Investigate flaky test" });
    const key = `local:${folder}`;
    const workspace = { key, folder, machine: null, name: "proj" };
    const controller = createArborController(world.host);
    const entry = (await discover(controller, world, { folder, key })).find((e) => e.resumeSessionId === sid);
    assert.equal(entry.title, "Investigate flaky test");

    await controller.renameHistoryEntry({ workspace, entry, title: "Flaky test hunt", now: 1_800_000_000_100 });
    assert.equal(jsonLines(world.read(null, rel)).at(-1).customTitle, "Flaky test hunt");
    const renamed = (await discover(controller, world, { folder, key })).find((e) => e.resumeSessionId === sid);
    assert.equal(renamed.title, "Flaky test hunt");

    await controller.renameHistoryEntry({ workspace, entry: renamed, title: "", now: 1_800_000_000_200 });
    assert.equal(jsonLines(world.read(null, rel)).at(-1).customTitle, "");
    const reset = (await discover(controller, world, { folder, key })).find((e) => e.resumeSessionId === sid);
    assert.equal(reset.title, "Investigate flaky test");
  });

  it("shows renames made by another client attached to the same machine (host sidecar)", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.vps, "api");
    const sid = "abcdefab-1111-2222-3333-abcdefabcdef";
    claudeTranscript(world, "vps", folder, sid, { prompt: "Remote prompt" });
    world.write(
      "vps",
      ".config/herdr-core/herdr-works-arbor.json",
      JSON.stringify({
        workspaceColors: { x: { color: "teal", updatedAt: 5 } },
        sessionTitles: { [`resume:claude:${sid}`]: { title: "Named elsewhere", updatedAt: 1_799_000_000_000 } },
      }),
    );
    const controller = createArborController(world.host);
    const entries = await discover(controller, world, { machine: "vps", folder, key: `vps:${folder}` });
    assert.equal(entries.find((e) => e.resumeSessionId === sid).title, "Named elsewhere");
  });
});

describe("Arbor v2 — native title readback without python3 (JS scanners)", () => {
  it("reads Codex thread names and Antigravity annotation titles through the JS fallback", async () => {
    const world = makeWorld({ python: false });
    const localFolder = path.join(world.homes.local, "svc");
    const codexId = "019a0000-0000-7000-8000-00000000000b";
    codexRollout(world, null, localFolder, codexId, { prompt: "Codex fallback prompt" });
    world.write(null, ".codex/session_index.jsonl", `${JSON.stringify({ id: codexId, thread_name: "Indexed name", updated_at: "2027-01-15T07:20:00Z" })}\n`);
    const remoteFolder = path.join(world.homes.vps, "web");
    const cid = "c0ffee00-9999-2222-3333-444444444444";
    agyHistory(world, "vps", remoteFolder, cid, { display: "Agy fallback prompt" });
    world.write("vps", `.gemini/antigravity-cli/annotations/${cid}.pbtxt`, 'title: "Caf\\303\\251 \\"plan\\""\n');
    const controller = createArborController(world.host);

    const local = await discover(controller, world, { folder: localFolder, key: `local:${localFolder}` });
    assert.equal(local.find((e) => e.resumeSessionId === codexId).title, "Indexed name");
    const remote = await discover(controller, world, { machine: "vps", folder: remoteFolder, key: `vps:${remoteFolder}` });
    assert.equal(remote.find((e) => e.resumeSessionId === cid).title, 'Café "plan"');
    assert.ok(world.calls.exec.some((c) => c.cmd === "python3"), "the python3 scan was attempted first");
  });
});

describe("Arbor v2 — Focus Dock reflects herdr-core renames", () => {
  it("publishes the renamed tab title to dockContext without any dock-side rename state", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "proj");
    const agents = [{ tab: "tb1", pane: "p1", address: "t1", program: "claude", title: "✳ Auto title" }];
    const controller = createArborController(world.host);
    const before = controller.sync(liveSnapshot(world, { folder, agents }));
    assert.equal(before.dockContext.sessions[0].title, "Auto title");

    const session = allSessions(before)[0];
    await controller.renameSession({ session, title: "Pinned task", snapshot: liveSnapshot(world, { folder, agents }) });
    const renamed = controller.sync(liveSnapshot(world, { folder, agents, tabNames: { tb1: "Pinned task" } }));
    assert.equal(renamed.dockContext.sessions[0].title, "Pinned task");
    assert.equal(world.calls.shared.get("herdr-works.arbor.dockContext").sessions[0].title, "Pinned task");
  });
});

describe("Arbor v2 — Claude conversation id resolution", () => {
  it("joins the foreground pid with ~/.claude/sessions/<pid>.json to disambiguate two fresh Claude Sessions in one folder", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.vps, "api");
    const sid1 = "11111111-0000-4000-8000-000000000001";
    const sid2 = "11111111-0000-4000-8000-000000000002";
    const rel1 = claudeTranscript(world, "vps", folder, sid1);
    const rel2 = claudeTranscript(world, "vps", folder, sid2);
    world.write("vps", ".claude/sessions/4101.json", JSON.stringify({ pid: 4101, sessionId: sid1, cwd: folder }));
    world.write("vps", ".claude/sessions/4102.json", JSON.stringify({ pid: 4102, sessionId: sid2, cwd: folder }));
    const snap = liveSnapshot(world, {
      machine: "vps",
      folder,
      agents: [
        { tab: "vps/tb1", pane: "vps/p1", address: "vps/t1", program: "claude", pid: 4101 },
        { tab: "vps/tb2", pane: "vps/p2", address: "vps/t2", program: "claude", pid: 4102 },
      ],
    });
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap)).find((s) => s.tabId === "vps/tb2");

    const result = await controller.renameSession({ session, title: "Second claude", snapshot: snap });

    assert.equal(result.native, "written");
    assert.equal(result.resumeSessionId, sid2);
    assert.equal(jsonLines(world.read("vps", rel2)).at(-1).customTitle, "Second claude");
    assert.ok(!world.read("vps", rel1).includes("custom-title"), "the neighbour transcript is untouched");
    const line = world.read("vps", rel2).trim().split("\n").at(-1);
    assert.ok(line.includes('"type":"custom-title"'), "compact JSON so Claude's substring match finds it");
  });

  it("never trusts a --fork-session parent id or a non-UUID -r search term", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "proj");
    const parent = "22222222-0000-4000-8000-000000000001";
    const rel = claudeTranscript(world, null, folder, parent);
    const snap = liveSnapshot(world, {
      folder,
      agents: [
        { tab: "tb1", pane: "p1", address: "t1", program: "claude", argv: ["claude", "--resume", parent, "--fork-session"] },
        { tab: "tb2", pane: "p2", address: "t2", program: "claude", argv: ["claude", "-r", "login bug"] },
      ],
    });
    const controller = createArborController(world.host);
    const session = allSessions(controller.project(snap)).find((s) => s.tabId === "tb1");

    const result = await controller.renameSession({ session, title: "Forked", snapshot: snap });

    assert.equal(result.native, "collision");
    assert.ok(!world.read(null, rel).includes("custom-title"));
    assert.deepEqual(world.calls.run, [{ cmd: "tab.rename", args: { id: "tb1", name: "Forked" } }]);
  });
});

describe("Arbor v2 — Session context menu popup layout", () => {
  it("computes an explicit pixel height from the rows each target shows", async () => {
    const { SESSION_MENU_LAYOUT: L } = await import("../mods/arbor-sidebar/core/session-rename.js");
    const { SEPARATOR, SESSION_COPY_ROWS, sessionMenuHeight, sessionMenuRows, sessionMenuRowsHeight } = await import(
      "../mods/arbor-sidebar/core/session-menu.js"
    );
    const sep = SEPARATOR;
    assert.deepEqual(sessionMenuRows({ kind: "session" }), [
      "peek", "copy", "rename", sep, "split-right", "split-down", sep, "mark-read", "todo", "restart", "pin", sep, "close",
    ]);
    assert.deepEqual(sessionMenuRows({ kind: "split-pane" }).filter((r) => r !== sep), [
      "peek", "copy", "rename", "split-right", "split-down", "mark-read", "todo", "restart", "close",
    ]);
    assert.ok(sessionMenuRows({ kind: "session", origin: "rail" }).includes("rename"), "rail pucks include Rename…");
    assert.ok(sessionMenuRows({ kind: "session" }).includes("rename"), "Sidebar session menu includes Rename… after Copy");
    assert.ok(sessionMenuRows({ kind: "split-pane" }).includes("rename"), "Sidebar split pane menu includes Rename… after Copy");
    assert.equal(sessionMenuHeight({ kind: "session" }), 2 * L.PADDING + 10 * L.ROW_HEIGHT + 3 * L.SEPARATOR_HEIGHT + 12 * L.ROW_GAP);
    for (const kind of ["session", "split-agent", "split-pane"]) {
      const h = sessionMenuHeight({ kind });
      assert.ok(sessionMenuRowsHeight(SESSION_COPY_ROWS) <= h, `${kind}: the Copy page fits`);
      assert.ok(2 * L.PADDING + 2 * L.ROW_HEIGHT + L.ROW_GAP <= h, `${kind}: rename mode fits`);
    }
  });
});

describe("Arbor v2 — rename surfaces are wired into the sidebar views", () => {
  const sidebarDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../mods/arbor-sidebar");
  const src = (f) => fs.readFileSync(path.join(sidebarDir, f), "utf8");

  it("Session and Split Pane rows open the context menu on right-click and rename on double-click", () => {
    const rows = src("session-rows.js");
    assert.equal((rows.match(/onRightDown:\s*openMenuOnRightClick\(ctx,\s*(session|pane)\)/g) ?? []).length, 2);
    assert.equal((rows.match(/clickOrRename\(ctx,\s*(session|pane),/g) ?? []).length, 2);
    assert.match(rows, /e\?\.click_count >= 2/);
  });

  it("the session-menu popup has an explicit pixel height and InputState is only built in handlers", () => {
    const menu = src("session-menu-view.js");
    assert.match(menu, /\.h\(height\)/);
    assert.match(menu, /height: sessionMenuHeight\(target, \{ accounts: offersAccountRestart\(target\) \}\)/);
    for (const view of [src("session-rename-view.js"), menu]) {
      const renderBodies = view.split(/export function /).filter((chunk) => /^render/.test(chunk));
      for (const body of renderBodies) assert.doesNotMatch(body, /InputState\.new/);
    }
    assert.match(src("overlays.js"), /mode === "session-menu"/);
    assert.match(src("main.js"), /releaseInlineRename\(this\.sessionRowState, /);
  });
});

describe("Arbor v2 — Session menu chrome tokens (review S2)", () => {
  it("renders the destructive Close row without agent attention tokens (CONTRIBUTING.md §4.3)", () => {
    const view = fs.readFileSync(
      path.join(path.dirname(new URL(import.meta.url).pathname), "..", "mods", "arbor-sidebar", "session-menu-view.js"),
      "utf8",
    );
    assert.equal(/\bt\.(working|blocked|done)\b/.test(view), false, "session menu must not reuse t.working/t.blocked/t.done");
  });
});

describe("Arbor v2 — Session menu Rename… restored on Sidebar with Double-click hint", () => {
  it("opens the rail's menu with origin rail and renders Double-click hint only on Sidebar tree rows", async () => {
    const { sessionMenuShowsRenameHint } = await import("../mods/arbor-sidebar/core/session-menu.js");
    assert.equal(sessionMenuShowsRenameHint({}), true);
    assert.equal(sessionMenuShowsRenameHint({ origin: "sidebar" }), true);
    for (const origin of ["rail", "inbox", "todo", "dock"]) {
      assert.equal(sessionMenuShowsRenameHint({ origin }), false, `${origin} menu omits Double-click hint`);
    }

    const sidebarDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../mods/arbor-sidebar");
    const rail = fs.readFileSync(path.join(sidebarDir, "narrow-rail.js"), "utf8");
    const calls = rail.match(/openSessionMenuOverlay\([^;]*\);/g) ?? [];
    assert.ok(calls.length >= 2);
    for (const call of calls) assert.match(call, /origin: "rail"/);

    const menuView = fs.readFileSync(path.join(sidebarDir, "session-menu-view.js"), "utf8");
    assert.match(menuView, /hint:\s*sessionMenuShowsRenameHint\(target\)\s*\?\s*tr\("menu\.session\.renameHint"\)\s*:\s*""/);
  });
});

describe("Arbor v2 — Escape cancels only the inline rename", () => {
  // Live finding: Escape in the Workspace menu's Session History rename closed the whole popup,
  // because Herdr's popup layer handles Escape before a raw on_key_down. The editor binds
  // Escape as an action under its own key context, which is deeper than the popup's.
  it("binds Escape to a cancel action under the inline rename key context", async () => {
    const { INLINE_RENAME_KEY_CONTEXT, INLINE_RENAME_ACTIONS, inlineRenameKeyBindings } = await import(
      "../mods/arbor-sidebar/core/session-rename.js"
    );
    assert.deepEqual(inlineRenameKeyBindings(), [
      { keystroke: "escape", action: INLINE_RENAME_ACTIONS.cancel, context: INLINE_RENAME_KEY_CONTEXT },
    ]);
    const sidebarDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../mods/arbor-sidebar");
    const view = fs.readFileSync(path.join(sidebarDir, "session-rename-view.js"), "utf8");
    assert.match(view, /\.key_context\(INLINE_RENAME_KEY_CONTEXT\)/);
    assert.match(view, /\.on_action\(INLINE_RENAME_ACTIONS\.cancel,/);
    assert.match(view, /bind_keys\(inlineRenameKeyBindings\(\)\)/);
  });
});

describe("Arbor v2 — a reset restores the tab name from before Arbor's first rename", () => {
  // Live finding: `tab.rename ""` unnames a tab, so a tab that had a launch-time or user name
  // (e.g. `tab.new --name ...`) lost it on reset and `herdr-app ls` listed it as its position ("1").
  it("records the prior tab name with the first override, keeps it across renames, and renames back to it on reset", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "proj");
    const agents = [{ tab: "tb1", pane: "p1", address: "t1", program: "claude" }];
    const at = (name, now) => ({ ...liveSnapshot(world, { folder, agents, tabNames: { tb1: name } }), now });
    const controller = createArborController(world.host);

    const snap1 = at("Refactor token validator", 1_800_000_000_000);
    const session = allSessions(controller.project(snap1))[0];
    await controller.renameSession({ session, title: "Token check", snapshot: snap1 });
    const firstRecords = Object.values(world.sidecar(null).sessionTitles);
    assert.ok(firstRecords.length >= 1);
    for (const rec of firstRecords) assert.equal(rec.baseName, "Refactor token validator");

    // The tab now carries Arbor's own name; a second rename must not capture it as the base.
    const snap2 = at("Token check", 1_800_000_000_100);
    await controller.renameSession({ session, title: "Token check v2", snapshot: snap2 });
    for (const rec of Object.values(world.sidecar(null).sessionTitles)) assert.equal(rec.baseName, "Refactor token validator");

    const snap3 = at("Token check v2", 1_800_000_000_200);
    const result = await controller.renameSession({ session, title: "", snapshot: snap3 });
    assert.deepEqual(world.calls.run.at(-1), { cmd: "tab.rename", args: { id: "tb1", name: "Refactor token validator" } });
    assert.deepEqual(world.calls.hc.at(-1), ["label", "t1", "herdr-works.arbor.title="]);
    for (const rec of Object.values(world.sidecar(null).sessionTitles)) {
      assert.equal(rec.title, null);
      assert.equal(rec.updatedAt, snap3.now);
    }
    assert.equal(result.title, "");
  });

  it("still unnames a tab that had no name of its own before the first rename", async () => {
    const world = makeWorld();
    const folder = path.join(world.homes.local, "proj");
    const agents = [{ tab: "tb1", pane: "p1", address: "t1", program: "claude" }];
    const controller = createArborController(world.host);
    const snap1 = { ...liveSnapshot(world, { folder, agents }), now: 1_800_000_000_000 };
    const session = allSessions(controller.project(snap1))[0];
    await controller.renameSession({ session, title: "Named once", snapshot: snap1 });
    const snap2 = { ...liveSnapshot(world, { folder, agents, tabNames: { tb1: "Named once" } }), now: 1_800_000_000_100 };
    await controller.renameSession({ session, title: "", snapshot: snap2 });
    assert.deepEqual(world.calls.run.at(-1), { cmd: "tab.rename", args: { id: "tb1", name: "" } });
  });
});

describe("Arbor v2 — opening the Session menu clears the row's hover chrome", () => {
  // Live finding: the popup took the pointer, so the row never saw its hover-leave and kept
  // [pin] [×] after the menu closed.
  it("drops the row hover state before the popup opens", () => {
    const sidebarDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../mods/arbor-sidebar");
    const rows = fs.readFileSync(path.join(sidebarDir, "session-rows.js"), "utf8");
    const body = rows.slice(rows.indexOf("function openMenuOnRightClick"), rows.indexOf("function childTerminalToggle"));
    assert.match(body, /clearRowHover\(ctx\.rowState\)/);
    assert.ok(body.indexOf("clearRowHover(") < body.indexOf("openSessionMenuOverlay("));
  });

  it("also drops it when a double-click starts the inline rename (the Input swallows the hover-leave)", () => {
    const sidebarDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../mods/arbor-sidebar");
    const rows = fs.readFileSync(path.join(sidebarDir, "session-rows.js"), "utf8");
    const body = rows.slice(rows.indexOf("function clickOrRename"), rows.indexOf("function openMenuOnRightClick"));
    assert.match(body, /clearRowHover\(ctx\.rowState\)/);
    assert.ok(body.indexOf("clearRowHover(") < body.indexOf("beginInlineRename("));
  });

  it("clearRowHover resets the Session, split-agent, and Child Terminal hover keys", async () => {
    const { clearRowHover } = await import("../mods/arbor-sidebar/core/session-row.js");
    const state = { hoveredSession: "s1", hoveredSplitKey: "tb1:p2", hoveredChildAddress: null, editing: null };
    assert.equal(clearRowHover(state), true);
    assert.deepEqual(state, { hoveredSession: null, hoveredSplitKey: null, hoveredChildAddress: null, editing: null });
    state.hoveredChildAddress = "t9";
    assert.equal(clearRowHover(state), true);
    assert.equal(state.hoveredChildAddress, null);
    assert.equal(clearRowHover(state), false);
  });
});
