import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  SYSTEM_NOTIFY_TEST_STATUS_KEY,
  createSystemNotifier,
} from "../mods/arbor-toast/core/system-notify.js";
import {
  TEST_SYSTEM_NOTIFICATION_COMMAND,
  buildLocalizedTestNotificationPayload,
  createSystemNotifyTestRunner,
} from "../mods/arbor-toast/core/system-notify-test.js";
import {
  ARBOR_DATA_SUBDIR,
  SHARED_KEYS,
} from "../mods/arbor-sidebar/core/storage.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { createTranslator } from "../mods/arbor-sidebar/core/i18n.js";
import {
  SYSTEM_NOTIFY_TEST_TIMEOUT_MS,
  resolveSystemNotificationTestFeedback,
} from "../mods/arbor-sidebar/core/notifications-status.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arborDir = path.resolve(__dirname, "..");

function makeSharedBridge(initialShared = {}) {
  const sharedMap = new Map(Object.entries(initialShared));
  const sharedHistory = [];
  return {
    sharedMap,
    sharedHistory,
    shared: (key) => sharedMap.get(key),
    setShared: (key, value) => {
      sharedMap.set(key, value);
      sharedHistory.push({ key, value: structuredClone(value) });
    },
  };
}

function makeFakeToastHost(bridge, overrides = {}) {
  const execCalls = [];
  let win =
    overrides.window !== undefined
      ? overrides.window
      : {
          platform: "macos",
          titlebar: "system",
          buttons: true,
          maximized: false,
          fullscreen: false,
          active: true,
          visible: true,
        };
  let nowMs = overrides.now ?? 50_000;

  const host = {
    checking: () => Boolean(overrides.checking),
    window: () => win,
    shared: bridge.shared,
    setShared: bridge.setShared,
    settings: () => overrides.settings ?? {},
    spaces: () => [],
    panes: () => [],
    agents: () => [],
    terminals: () => [],
    home: () => "/Users/alice",
    async exec(command, args = [], options = {}) {
      execCalls.push({ command, args, options });
      if (typeof overrides.exec === "function") {
        return overrides.exec(command, args, options);
      }
      if (command === "which" && args[0] === "terminal-notifier") {
        return { code: 1, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  };

  return {
    host,
    execCalls,
    now: () => nowMs,
    advance(ms) {
      nowMs += ms;
    },
    setWindow(next) {
      win = next;
    },
  };
}

describe("arbor-toast test-system-notification command runner & shared status lifecycle", () => {
  it("builds localized test notification payloads from the active Locale Catalog", () => {
    const en = buildLocalizedTestNotificationPayload("en");
    assert.equal(en.title, "Arbor");
    assert.equal(en.subtitle, "System Notifications");
    assert.equal(en.body, "Native unfocused notifications are working on this computer.");

    const zh = buildLocalizedTestNotificationPayload("zh-CN");
    assert.equal(zh.title, "Arbor");
    assert.notEqual(zh.subtitle, en.subtitle);
    assert.notEqual(zh.body, en.body);

    const ja = buildLocalizedTestNotificationPayload("ja");
    assert.notEqual(ja.subtitle, en.subtitle);
    assert.notEqual(ja.body, en.body);
  });

  it("publishes sending -> sent with monotonic seq, bypasses active-window/toggle/cooldown guards, and delivers localized macOS test notification", async () => {
    const bridge = makeSharedBridge({
      [SHARED_KEYS.SETTINGS]: { locale: "zh-CN", systemNotifications: false },
    });
    const env = makeFakeToastHost(bridge, {
      window: {
        platform: "macos",
        titlebar: "system",
        buttons: true,
        maximized: false,
        fullscreen: false,
        active: true,
        visible: true,
      },
    });
    const notifier = createSystemNotifier(env.host, { now: env.now });
    const runner = createSystemNotifyTestRunner({
      notifier,
      readLocale: () => bridge.shared(SHARED_KEYS.SETTINGS)?.locale ?? "en",
      readStatus: () => bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY),
      publishStatus: (status) => bridge.setShared(SYSTEM_NOTIFY_TEST_STATUS_KEY, status),
      now: env.now,
    });

    assert.equal(TEST_SYSTEM_NOTIFICATION_COMMAND, "test-system-notification");

    const first = await runner.run();
    assert.equal(first.seq, 1);
    assert.equal(first.status, "sent");
    assert.equal(first.detail, null);
    assert.equal(first.backend, "osascript");
    assert.equal(first.at, 50_000);

    const statusEvents = bridge.sharedHistory
      .filter((e) => e.key === SYSTEM_NOTIFY_TEST_STATUS_KEY)
      .map((e) => ({ seq: e.value.seq, status: e.value.status, detail: e.value.detail }));
    assert.deepEqual(statusEvents, [
      { seq: 1, status: "sending", detail: null },
      { seq: 1, status: "sent", detail: null },
    ]);

    const osascriptCall = env.execCalls.find((c) => c.command === "osascript");
    assert.ok(osascriptCall, "expected osascript invocation even while window.active === true and toggle === false");
    const zhExpected = buildLocalizedTestNotificationPayload("zh-CN");
    assert.ok(osascriptCall.args[1].includes(zhExpected.subtitle));
    assert.ok(osascriptCall.args[1].includes(zhExpected.body));

    // Immediate back-to-back test bypasses 5s cooldown & increments seq
    env.advance(100);
    const second = await runner.run();
    assert.equal(second.seq, 2);
    assert.equal(second.status, "sent");
    assert.equal(env.execCalls.filter((c) => c.command === "osascript").length, 2);
  });

  it("publishes failed status with concise detail on non-zero exit or thrown exec error, and unsupported cleanly on Linux", async () => {
    // 1. Non-zero exit with stderr detail
    const failBridge = makeSharedBridge({
      [SHARED_KEYS.SETTINGS]: { locale: "en", systemNotifications: true },
    });
    const failEnv = makeFakeToastHost(failBridge, {
      exec: async (cmd) => {
        if (cmd === "which") return { code: 1, stdout: "", stderr: "" };
        return { code: 1, stdout: "", stderr: "osascript: permission denied\n" };
      },
    });
    const failRunner = createSystemNotifyTestRunner({
      notifier: createSystemNotifier(failEnv.host, { now: failEnv.now }),
      readLocale: () => "en",
      readStatus: () => failBridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY),
      publishStatus: (s) => failBridge.setShared(SYSTEM_NOTIFY_TEST_STATUS_KEY, s),
      now: failEnv.now,
    });
    const failed = await failRunner.run();
    assert.equal(failed.status, "failed");
    assert.equal(failed.detail, "osascript: permission denied");
    assert.equal(failBridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY).status, "failed");
    assert.equal(
      failBridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY).detail,
      "osascript: permission denied",
    );

    // 2. Linux clean unsupported no-op with zero exec calls
    const linuxBridge = makeSharedBridge();
    const linuxEnv = makeFakeToastHost(linuxBridge, {
      window: {
        platform: "linux",
        titlebar: "system",
        buttons: true,
        maximized: false,
        fullscreen: false,
        active: true,
        visible: true,
      },
    });
    const linuxRunner = createSystemNotifyTestRunner({
      notifier: createSystemNotifier(linuxEnv.host, { now: linuxEnv.now }),
      readLocale: () => "en",
      readStatus: () => linuxBridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY),
      publishStatus: (s) => linuxBridge.setShared(SYSTEM_NOTIFY_TEST_STATUS_KEY, s),
      now: linuxEnv.now,
    });
    const unsupported = await linuxRunner.run();
    assert.equal(unsupported.status, "unsupported");
    assert.equal(linuxEnv.execCalls.length, 0);
    assert.equal(linuxBridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY).status, "unsupported");
  });

  it("keeps seq monotonic across host restarts, ignores stale overlapping completions, and suppresses publishing after close", async () => {
    const bridge = makeSharedBridge({
      [SYSTEM_NOTIFY_TEST_STATUS_KEY]: {
        seq: 4,
        status: "sent",
        detail: null,
        backend: "osascript",
        at: 1000,
      },
    });

    const resolvers = [];
    let closed = false;
    const fakeNotifier = {
      sendTest: () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    };
    let clock = 2000;
    const runner = createSystemNotifyTestRunner({
      notifier: fakeNotifier,
      readLocale: () => "en",
      readStatus: () => bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY),
      publishStatus: (s) => bridge.setShared(SYSTEM_NOTIFY_TEST_STATUS_KEY, s),
      now: () => clock,
      isClosed: () => closed,
    });

    const p1 = runner.run(); // seq 5
    clock = 2100;
    const p2 = runner.run(); // seq 6
    assert.equal(bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY).seq, 6);
    assert.equal(bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY).status, "sending");

    // Second run finishes first -> publishes seq 6 sent
    clock = 2200;
    resolvers[1]({ ok: true, state: "sent", backend: "osascript", reason: null });
    await p2;
    assert.equal(bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY).seq, 6);
    assert.equal(bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY).status, "sent");

    // First run finishes late with failure -> MUST NOT clobber newer seq 6
    clock = 2300;
    resolvers[0]({ ok: false, state: "failed", backend: "osascript", reason: "late error" });
    await p1;
    assert.equal(bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY).seq, 6);
    assert.equal(bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY).status, "sent");

    // Closed runner discards completion silently
    const p3 = runner.run(); // seq 7
    closed = true;
    resolvers[2]({ ok: true, state: "sent", backend: "osascript", reason: null });
    await p3;
    assert.equal(bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY).status, "sending");
  });
});

describe("Sidebar controller wiring, cross-mod round-trip & inline status projection", () => {
  it("routes triggerSystemNotificationTest via host.run with zero sidebar exec, reads shared test status, and persists systemNotifications client-locally", async () => {
    const bridge = makeSharedBridge();
    const files = new Map();
    const writes = [];
    const runCalls = [];
    const sidebarExecCalls = [];

    const sidebarHost = {
      appHome: () => "/fake/herdr-home",
      home: () => "/Users/alice",
      async mkdir() {},
      async readTextFile(p) {
        return files.has(p) ? files.get(p) : null;
      },
      async writeTextFile(p, text, expected) {
        writes.push(p);
        const cur = files.has(p) ? files.get(p) : null;
        if (cur !== expected) throw new Error(`CAS mismatch for ${p}`);
        files.set(p, text);
        return null;
      },
      async exec(cmd, args, opts) {
        sidebarExecCalls.push({ cmd, args, opts });
        return { code: 0, stdout: "", stderr: "" };
      },
      run(cmd, args) {
        runCalls.push({ cmd, args });
      },
      setAgentOrder() {},
      shared: bridge.shared,
      setShared: bridge.setShared,
      readStorage: () => undefined,
      writeStorage() {},
    };

    const controller = createArborController(sidebarHost);
    await controller.loadPersistence();
    assert.equal(controller.registry.getSettings().systemNotifications, true);
    assert.equal(SHARED_KEYS.SYSTEM_NOTIFY_TEST_STATUS, SYSTEM_NOTIFY_TEST_STATUS_KEY);

    // Toggle Off -> persists client-locally, broadcasts shared settings, never writes Host Sidecar
    controller.registry.updateSettings({ systemNotifications: false });
    await controller.flushPersistence();
    const settingsPath = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}/settings.json`;
    assert.equal(JSON.parse(files.get(settingsPath)).systemNotifications, false);
    assert.equal(bridge.shared(SHARED_KEYS.SETTINGS).systemNotifications, false);
    assert.equal(writes.some((p) => p.includes("herdr-works-arbor.json")), false);

    // Trigger Test from sidebar -> invokes arbor-toast.test-system-notification with zero sidebar exec
    assert.equal(controller.triggerSystemNotificationTest(), true);
    assert.deepEqual(runCalls, [{ cmd: "arbor-toast.test-system-notification", args: undefined }]);
    assert.equal(sidebarExecCalls.length, 0);

    // Simulate arbor-toast host handling the command and publishing shared status
    const toastEnv = makeFakeToastHost(bridge, { now: 80_000 });
    const toastRunner = createSystemNotifyTestRunner({
      notifier: createSystemNotifier(toastEnv.host, { now: toastEnv.now }),
      readLocale: () => bridge.shared(SHARED_KEYS.SETTINGS)?.locale ?? "en",
      readStatus: () => bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY),
      publishStatus: (s) => bridge.setShared(SYSTEM_NOTIFY_TEST_STATUS_KEY, s),
      now: toastEnv.now,
    });
    await toastRunner.run();

    const observed = controller.getSystemNotificationTestStatus();
    assert.equal(observed.seq, 1);
    assert.equal(observed.status, "sent");
    assert.equal(observed.detail, null);
    assert.equal(observed.at, 80_000);
  });

  it("projects localized inline feedback states (idle, optimistic sending, sent, failed with detail, unsupported) and ignores stale sessions", () => {
    const tr = createTranslator("en");

    // Idle when no status exists
    assert.deepEqual(
      resolveSystemNotificationTestFeedback(null, { minAt: 1000, tr }),
      { state: "idle", text: "Sends a silent test alert even while Herdr is focused." },
    );

    // Stale status from before Settings opened -> stays idle
    assert.deepEqual(
      resolveSystemNotificationTestFeedback(
        { seq: 2, status: "sent", detail: null, at: 500 },
        { minAt: 1000, tr },
      ),
      { state: "idle", text: "Sends a silent test alert even while Herdr is focused." },
    );

    // Optimistic sending immediately after click before toast host publishes next seq
    assert.deepEqual(
      resolveSystemNotificationTestFeedback(
        { seq: 2, status: "sent", detail: null, at: 500 },
        { minAt: 1000, pending: { baseSeq: 2, requestedAt: 1200 }, tr },
      ),
      { state: "sending", text: "Sending…" },
    );

    // Authoritative sent status
    assert.deepEqual(
      resolveSystemNotificationTestFeedback(
        { seq: 3, status: "sent", detail: null, at: 1250 },
        { minAt: 1000, pending: { baseSeq: 2, requestedAt: 1200 }, tr },
      ),
      { state: "sent", text: "Sent" },
    );

    // Failed with detail vs failed without detail
    assert.deepEqual(
      resolveSystemNotificationTestFeedback(
        { seq: 4, status: "failed", detail: "exit 1", at: 1300 },
        { minAt: 1000, tr },
      ),
      { state: "failed", text: "Failed: exit 1" },
    );
    assert.deepEqual(
      resolveSystemNotificationTestFeedback(
        { seq: 5, status: "failed", detail: null, at: 1350 },
        { minAt: 1000, tr },
      ),
      { state: "failed", text: "Failed" },
    );

    // Unsupported on Linux
    assert.deepEqual(
      resolveSystemNotificationTestFeedback(
        { seq: 6, status: "unsupported", detail: "unsupported-platform", at: 1400 },
        { minAt: 1000, tr },
      ),
      { state: "unsupported", text: "Unsupported on this OS" },
    );
  });

  it("mounts Notifications in Settings -> General (not Canopy), keeps view files <= 800 lines, and enforces semantic tokens & zero sidebar exec", () => {
    const sidebarDir = path.join(arborDir, "mods", "arbor-sidebar");
    const toastDir = path.join(arborDir, "mods", "arbor-toast");

    const dialogSrc = fs.readFileSync(path.join(sidebarDir, "settings-dialog.js"), "utf8");
    const notifSrc = fs.readFileSync(path.join(sidebarDir, "settings-notifications.js"), "utf8");
    const canopySrc = fs.readFileSync(path.join(arborDir, "mods", "arbor-status", "settings-canopy.js"), "utf8");
    const toastMainSrc = fs.readFileSync(path.join(toastDir, "main.js"), "utf8");

    assert.ok(dialogSrc.split("\n").length <= 800, "settings-dialog.js must stay <= 800 lines");
    assert.ok(notifSrc.split("\n").length <= 800, "settings-notifications.js must stay <= 800 lines");
    assert.ok(toastMainSrc.split("\n").length <= 800, "arbor-toast/main.js must stay <= 800 lines");

    assert.match(dialogSrc, /renderNotificationsSection/);
    assert.equal(canopySrc.includes("systemNotifications"), false);
    assert.match(notifSrc, /arbor-setting-system-notifications/);
    assert.match(notifSrc, /arbor-setting-system-notifications-test/);
    assert.match(notifSrc, /systemNotifications/);
    assert.match(notifSrc, /triggerSystemNotificationTest/);
    assert.equal(/\bherdr\.exec\b|\bexec\s*\(/.test(notifSrc), false, "sidebar notifications view must have zero exec calls");
    assert.equal(
      /\bt\.(?:working|blocked|done)\b/.test(notifSrc),
      false,
      "settings-notifications.js must reserve working/blocked/done strictly for live Session attention",
    );
    assert.match(toastMainSrc, /TEST_SYSTEM_NOTIFICATION_COMMAND/);
  });

  it("cold-start regression: ArborToast host initializes command loop and test runner on first render when init() saw window() === null", async () => {
    const sharedState = new Map([
      ["herdr-works.arbor.toastHostReady", false],
      [SHARED_KEYS.SETTINGS, { locale: "en", systemNotifications: true }],
    ]);
    const execCalls = [];
    let currentWindow = null;
    let isChecking = false;
    let currentProps = { mode: "host", float: "arbor-toast-host" };
    const commandQueue = [];
    const commandWaiters = [];
    let resolveNextCommandSubscribed = null;
    const nextCommandSubscribed = new Promise((resolve) => {
      resolveNextCommandSubscribed = resolve;
    });
    let resolveTestStatusSent = null;
    const testStatusSent = new Promise((resolve) => {
      resolveTestStatusSent = resolve;
    });

    const mockHerdr = {
      checking: () => isChecking,
      window: () => currentWindow,
      props: () => currentProps,
      theme: () => ({ foreground: "#fff", muted: "#888", dim: "#666", border: "#333", popover: "#111" }),
      settings: () => ({ zoom: 1 }),
      spaces: () => [],
      panes: () => [],
      agents: () => [],
      terminals: () => [],
      focused: () => null,
      layout: () => ({}),
      home: () => "/Users/alice",
      shared: (key) => sharedState.get(key),
      setShared: (key, value) => {
        sharedState.set(key, value);
        if (key === SYSTEM_NOTIFY_TEST_STATUS_KEY && value?.status === "sent") {
          resolveTestStatusSent?.(value);
        }
        return null;
      },
      run: () => null,
      openOverlay: () => "ov1",
      closeOverlay: () => null,
      hc: async () => ({ code: 0, stdout: "", stderr: "" }),
      exec: async (cmd, args = [], opts = {}) => {
        execCalls.push({ cmd, args, opts });
        if (cmd === "which" && args[0] === "terminal-notifier") {
          return { code: 1, stdout: "", stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
      nextCommand: () => {
        if (commandQueue.length > 0) {
          return Promise.resolve(commandQueue.shift());
        }
        return new Promise((resolve) => {
          commandWaiters.push(resolve);
          resolveNextCommandSubscribed?.();
        });
      },
    };

    const pushCommand = (cmd) => {
      if (commandWaiters.length > 0) {
        commandWaiters.shift()(cmd);
      } else {
        commandQueue.push(cmd);
      }
    };

    const makeEl = () => {
      const proxy = new Proxy(
        {},
        {
          get(_target, prop) {
            if (prop === "then") return undefined;
            return () => proxy;
          },
        },
      );
      return proxy;
    };

    globalThis.__arborToastColdStartTestHerdr = mockHerdr;
    globalThis.__arborToastColdStartMakeEl = makeEl;

    const hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "herdr") return { shortCircuit: true, url: "virtual:arbor-toast-test-herdr" };
        if (specifier === "gpui-kit") return { shortCircuit: true, url: "virtual:arbor-toast-test-gpui-kit" };
        if (specifier === "gpui-base") return { shortCircuit: true, url: "virtual:arbor-toast-test-gpui-base" };
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === "virtual:arbor-toast-test-herdr") {
          return {
            shortCircuit: true,
            format: "module",
            source: `
              const h = globalThis.__arborToastColdStartTestHerdr;
              export const checking = (...a) => h.checking(...a);
              export const window = (...a) => h.window(...a);
              export const props = (...a) => h.props(...a);
              export const theme = (...a) => h.theme(...a);
              export const settings = (...a) => h.settings(...a);
              export const spaces = (...a) => h.spaces(...a);
              export const panes = (...a) => h.panes(...a);
              export const agents = (...a) => h.agents(...a);
              export const terminals = (...a) => h.terminals(...a);
              export const focused = (...a) => h.focused(...a);
              export const layout = (...a) => h.layout(...a);
              export const home = (...a) => h.home(...a);
              export const shared = (...a) => h.shared(...a);
              export const setShared = (...a) => h.setShared(...a);
              export const run = (...a) => h.run(...a);
              export const openOverlay = (...a) => h.openOverlay(...a);
              export const closeOverlay = (...a) => h.closeOverlay(...a);
              export const hc = (...a) => h.hc(...a);
              export const exec = (...a) => h.exec(...a);
              export const nextCommand = (...a) => h.nextCommand(...a);
            `,
          };
        }
        if (url === "virtual:arbor-toast-test-gpui-kit") {
          return {
            shortCircuit: true,
            format: "module",
            source: `
              export class View {}
              export const div = () => globalThis.__arborToastColdStartMakeEl();
              export const svg = () => globalThis.__arborToastColdStartMakeEl();
              export const image = () => globalThis.__arborToastColdStartMakeEl();
            `,
          };
        }
        if (url === "virtual:arbor-toast-test-gpui-base") {
          return {
            shortCircuit: true,
            format: "module",
            source: `
              const mk = () => globalThis.__arborToastColdStartMakeEl();
              export const h_flex = mk;
              export const v_flex = mk;
              export const Popup = { new: mk };
              export const Input = { new: mk };
              export const InputState = { new: () => ({ release() {} }) };
              export const TextView = { markdown: mk };
              export const ScrollHandle = { new: () => ({ release() {}, scroll_to_item() {} }) };
            `,
          };
        }
        return nextLoad(url, context);
      },
    });

    const spawned = [];
    const makeCx = () => ({
      notify() {},
      spawn(fn) {
        const p = Promise.resolve().then(() => fn(makeCx()));
        spawned.push(p);
        return p;
      },
      timer: { after() {} },
    });

    try {
      const toastMainUrl = `${pathToFileURL(path.join(arborDir, "mods", "arbor-toast", "main.js")).href}?coldstart=1`;
      const { default: ArborToast } = await import(toastMainUrl);

      // Step 1: check-mode stays completely inert (no command loop, no shared writes)
      isChecking = true;
      currentWindow = null;
      const checkView = new ArborToast();
      checkView.init(currentProps, makeCx());
      checkView.render(makeCx());
      assert.equal(sharedState.get("herdr-works.arbor.toastHostReady"), false);
      assert.equal(commandWaiters.length, 0);

      // Step 2: live cold start — init() sees checking() === false and window() === null,
      // then frame-1 render() sees the attached macOS window.
      isChecking = false;
      currentWindow = null;
      const liveView = new ArborToast();
      liveView.init(currentProps, makeCx());
      assert.equal(sharedState.get("herdr-works.arbor.toastHostReady"), false);

      currentWindow = {
        platform: "macos",
        titlebar: "none",
        buttons: false,
        maximized: false,
        fullscreen: false,
        active: true,
        visible: true,
      };
      liveView.render(makeCx());

      assert.equal(
        sharedState.get("herdr-works.arbor.toastHostReady"),
        true,
        "arbor-toast host must activate on first live render when init() saw window() === null",
      );

      // Wait deterministically for the spawned command loop to subscribe to nextCommand()
      await nextCommandSubscribed;
      assert.equal(commandWaiters.length, 1, "arbor-toast host must start its nextCommand() loop after cold start");

      pushCommand(TEST_SYSTEM_NOTIFICATION_COMMAND);
      const status = await testStatusSent;

      assert.equal(status?.status, "sent", "test-system-notification must complete and publish sent status");
      assert.equal(status?.seq, 1);
      assert.equal(status?.backend, "osascript");
      assert.ok(execCalls.some((c) => c.cmd === "osascript"));

      await liveView.close(makeCx());
      pushCommand(null);
      await Promise.allSettled(spawned);
    } finally {
      hook.deregister();
      delete globalThis.__arborToastColdStartTestHerdr;
      delete globalThis.__arborToastColdStartMakeEl;
    }
  });

  it("defensively times out stuck Sending feedback when no host responds or an in-flight sending record stalls", () => {
    const tr = createTranslator("en");
    assert.ok(Number.isFinite(SYSTEM_NOTIFY_TEST_TIMEOUT_MS) && SYSTEM_NOTIFY_TEST_TIMEOUT_MS >= 8_000);

    // Within timeout window -> stays sending
    assert.deepEqual(
      resolveSystemNotificationTestFeedback(null, {
        minAt: 1000,
        pending: { baseSeq: 0, requestedAt: 2000 },
        now: 2000 + SYSTEM_NOTIFY_TEST_TIMEOUT_MS - 1,
        tr,
      }),
      { state: "sending", text: "Sending…" },
    );

    // Past timeout with no response from arbor-toast -> transitions to failed instead of hanging forever
    assert.deepEqual(
      resolveSystemNotificationTestFeedback(null, {
        minAt: 1000,
        pending: { baseSeq: 0, requestedAt: 2000 },
        now: 2000 + SYSTEM_NOTIFY_TEST_TIMEOUT_MS,
        tr,
      }),
      { state: "failed", text: "Failed: timed out" },
    );

    // Past timeout when arbor-toast wrote `sending` and then died before writing a terminal status
    assert.deepEqual(
      resolveSystemNotificationTestFeedback(
        { seq: 1, status: "sending", detail: null, at: 2100 },
        {
          minAt: 1000,
          pending: { baseSeq: 0, requestedAt: 2000 },
          now: 2100 + SYSTEM_NOTIFY_TEST_TIMEOUT_MS,
          tr,
        },
      ),
      { state: "failed", text: "Failed: timed out" },
    );
  });

  it("recovers cleanly via getNotifier() if a prior systemNotifier singleton was closed during hot reload", async () => {
    const bridge = makeSharedBridge({ [SHARED_KEYS.SETTINGS]: { locale: "en" } });
    const env1 = makeFakeToastHost(bridge, { now: 90_000 });
    const closedNotifier = createSystemNotifier(env1.host, { now: env1.now });
    closedNotifier.close();

    const env2 = makeFakeToastHost(bridge, { now: 91_000 });
    const freshNotifier = createSystemNotifier(env2.host, { now: env2.now });
    let calls = 0;

    const runner = createSystemNotifyTestRunner({
      notifier: closedNotifier,
      getNotifier: () => {
        calls += 1;
        return freshNotifier;
      },
      readLocale: () => "en",
      readStatus: () => bridge.shared(SYSTEM_NOTIFY_TEST_STATUS_KEY),
      publishStatus: (s) => bridge.setShared(SYSTEM_NOTIFY_TEST_STATUS_KEY, s),
      now: env2.now,
    });

    const res = await runner.run();
    assert.equal(calls, 1);
    assert.equal(res?.status, "sent");
    assert.equal(res?.backend, "osascript");
  });
});
