// Shared GPUI-free fake host, fake cx, fake UI handles, and Panel Session test
// adapter fed with real recorded `herdr-accounts --json` fixtures.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPanelSession, ENDPOINT_TEXT_FIELDS } from "../../mods/account-manager/core/panel-session.js";

export function fixture(name) {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}.json`, import.meta.url)), "utf8");
}

export function fixtureJson(name) {
  return JSON.parse(fixture(name));
}

export function ran(name, code = 0) {
  return { code, stdout: fixture(name), stderr: "" };
}

export function okJson(obj, code = 0) {
  return { code, stdout: JSON.stringify(obj), stderr: "" };
}

export function createFakeCx() {
  let notifyCount = 0;
  let stopCount = 0;
  const clipboard = [];
  const afterTimers = [];
  const everyTimers = [];
  const tasks = [];

  const cx = {
    get notifyCount() {
      return notifyCount;
    },
    get stopCount() {
      return stopCount;
    },
    clipboard,
    afterTimers,
    everyTimers,
    tasks,
    notify() {
      notifyCount += 1;
    },
    stop_propagation() {
      stopCount += 1;
    },
    write_to_clipboard(text) {
      clipboard.push(text);
    },
    spawn(fn) {
      let cancelled = false;
      const task = {
        cancel() {
          cancelled = true;
        },
        is_done() {
          return cancelled;
        },
        get cancelled() {
          return cancelled;
        },
      };
      tasks.push(task);
      task.promise = Promise.resolve().then(() => fn(cx));
      return task;
    },
    async drainTasks(fromIndex = 0) {
      let seen = fromIndex;
      while (seen < tasks.length) {
        const batch = tasks.slice(seen).filter((t) => !t.cancelled).map((t) => t.promise);
        seen = tasks.length;
        await Promise.all(batch);
      }
    },
    timer: {
      after(ms, fn) {
        let cancelled = false;
        const entry = {
          ms,
          fn,
          cancel() {
            cancelled = true;
          },
          is_done() {
            return cancelled;
          },
          get cancelled() {
            return cancelled;
          },
          fire() {
            if (!cancelled) fn(cx);
          },
        };
        afterTimers.push(entry);
        return entry;
      },
      every(ms, fn) {
        let cancelled = false;
        const entry = {
          ms,
          fn,
          cancel() {
            cancelled = true;
          },
          is_done() {
            return cancelled;
          },
          get cancelled() {
            return cancelled;
          },
          fire() {
            if (!cancelled) fn(cx);
          },
        };
        everyTimers.push(entry);
        return entry;
      },
    },
  };
  return cx;
}

function createFakeInput() {
  let value = "";
  let focused = false;
  let focusedCount = 0;
  let blurredCount = 0;
  let released = false;
  return {
    value: () => value,
    set_value: (v) => {
      value = String(v);
    },
    focus: () => {
      focused = true;
      focusedCount += 1;
    },
    blur: () => {
      focused = false;
      blurredCount += 1;
    },
    release: () => {
      released = true;
      return true;
    },
    get focused() {
      return focused;
    },
    get focusedCount() {
      return focusedCount;
    },
    get blurredCount() {
      return blurredCount;
    },
    get released() {
      return released;
    },
  };
}

function createFakeFocusHandle() {
  let focusedCount = 0;
  let released = false;
  return {
    focus: () => {
      focusedCount += 1;
    },
    release: () => {
      released = true;
      return true;
    },
    get focusedCount() {
      return focusedCount;
    },
    get released() {
      return released;
    },
  };
}

export function createFakeUiHandles(endpointFields = ENDPOINT_TEXT_FIELDS) {
  let releasedScroll = false;

  const profileInput = createFakeInput();
  const endpointInputs = {};
  for (const field of endpointFields) {
    endpointInputs[field] = createFakeInput();
  }
  const rootFocus = createFakeFocusHandle();
  const machineMenuFocus = createFakeFocusHandle();
  const endpointFormFocus = createFakeFocusHandle();
  const linkEditorFocus = createFakeFocusHandle();
  const scrollHandle = {
    release: () => {
      releasedScroll = true;
      return true;
    },
    get released() {
      return releasedScroll;
    },
  };
  return {
    profileInput,
    rootFocus,
    machineMenuFocus,
    endpointFormFocus,
    linkEditorFocus,
    scrollHandle,
    endpointInputs,
  };
}

export function createCommandQueue() {
  const waiters = [];
  return {
    nextCommand() {
      return new Promise((resolve) => {
        waiters.push(resolve);
      });
    },
    push(cmd) {
      const resolve = waiters.shift();
      if (resolve) resolve(cmd);
    },
  };
}

export function createFakeHost(overrides = {}) {
  let currentNow = overrides.now ?? 1_733_800_000_000;
  let checking = overrides.checking ?? false;
  let win = "window" in overrides ? overrides.window : { visible: true, active: true, platform: "macos" };
  let locale = overrides.locale ?? "en";
  let spacesList = overrides.spaces ?? [
    { id: "s1", name: "app", folder: "/Users/dev/work/app", machine: null, active: true },
  ];
  let machinesList = overrides.machines ?? [{ name: null, layout: "ready" }];
  let focusedState = "focused" in overrides ? overrides.focused : { space: "s1", cwd: "/Users/dev/work/app" };
  const propsVal = overrides.props ?? {};
  const files = overrides.files instanceof Map ? overrides.files : new Map(Object.entries(overrides.files ?? {}));
  const execCalls = [];
  const runCalls = [];
  const installCalls = [];
  const sharedWrites = [];
  const writeCalls = [];
  const mkdirCalls = [];
  const closedOverlays = [];
  const cmdQueue = createCommandQueue();

  const host = {
    execCalls,
    runCalls,
    installCalls,
    sharedWrites,
    writeCalls,
    mkdirCalls,
    closedOverlays,
    cmdQueue,
    files,
    setNow(ts) {
      currentNow = ts;
    },
    advance(ms) {
      currentNow += ms;
    },
    setChecking(v) {
      checking = Boolean(v);
    },
    setWindow(w) {
      win = w;
    },
    setLocale(next) {
      locale = next;
    },
    setSpaces(list) {
      spacesList = list;
    },
    setMachines(list) {
      machinesList = list;
    },
    setFocused(f) {
      focusedState = f;
    },
    now: () => currentNow,
    home: () => overrides.home ?? "/Users/dev",
    appHome: () => overrides.appHome ?? "/Users/dev/.config/herdr-app",
    props: () => propsVal,
    window: () => win,
    checking: () => checking,
    spaces: () => spacesList,
    machines: () => machinesList,
    focused: () => focusedState,
    getLocale: () => (typeof overrides.getLocale === "function" ? overrides.getLocale() : locale),
    closeOverlay: (id) => {
      closedOverlays.push(id);
      overrides.closeOverlay?.(id);
    },
    nextCommand: "nextCommand" in overrides ? overrides.nextCommand : () => cmdQueue.nextCommand(),
    shared: (key) => {
      for (let i = sharedWrites.length - 1; i >= 0; i--) {
        if (sharedWrites[i][0] === key) return sharedWrites[i][1];
      }
      return undefined;
    },
    setShared: (key, value) => {
      sharedWrites.push([key, value]);
    },
    mkdir: async (dir, opts) => {
      mkdirCalls.push([dir, opts]);
    },
    readTextFile: async (path, opts) => {
      if (overrides.readTextFile) return overrides.readTextFile(path, opts, files);
      return files.has(path) ? files.get(path) : null;
    },
    writeTextFile: async (path, text, expected) => {
      writeCalls.push({ path, text, expected });
      if (overrides.writeTextFile) return overrides.writeTextFile(path, text, expected, files);
      const current = files.has(path) ? files.get(path) : null;
      if (current !== expected) {
        throw new Error("CAS mismatch: file changed on disk");
      }
      files.set(path, text);
      return null;
    },
    exec: async (cmd, args, opts) => {
      execCalls.push({ cmd, args, opts });
      if (overrides.exec) return overrides.exec(cmd, args, opts);
      if (args[0] === "status") return ran("status-multi-healthy");
      if (args[0] === "quota") return ran("quota-healthy-critical");
      if (args[0] === "create") return ran("create-work");
      if (args[0] === "remove") return ran("remove-ok");
      return { code: 0, stdout: "{}", stderr: "" };
    },
    run: (name, args) => {
      runCalls.push({ name, args });
      return null;
    },
  };
  if (typeof overrides.installCli === "function") {
    host.installCli = async (opts) => {
      installCalls.push(opts);
      return overrides.installCli(opts);
    };
  }
  return host;
}

export function createPanelSessionHarness(overrides = {}) {
  const host = createFakeHost(overrides);
  const cx = createFakeCx();
  const handles = createFakeUiHandles();
  const session = createPanelSession(host, handles);
  return {
    session,
    host,
    cx,
    handles,
    cmdQueue: host.cmdQueue,
    closedOverlays: host.closedOverlays,
    execCalls: host.execCalls,
    runCalls: host.runCalls,
    installCalls: host.installCalls,
    sharedWrites: host.sharedWrites,
    setChecking: host.setChecking,
    setWindow: host.setWindow,
    advance: host.advance,
    drain: () => cx.drainTasks(),
  };
}
