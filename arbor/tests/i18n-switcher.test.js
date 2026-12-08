// Quick Switcher & cross-machine Folder Navigator localization (en / zh-CN).
// Tests pure model contracts, navigator controller seams, raw CLI stderr preservation,
// native folder-picker prompt localization, and switcher view static guardrails.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LOCALE_CATALOGS } from "../mods/arbor-sidebar/core/i18n.js";
import * as navigatorModel from "../mods/arbor-sidebar/core/navigator-model.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arborDir = path.resolve(__dirname, "..");

describe("Arbor Quick Switcher & Folder Navigator model localization (en / zh-CN)", () => {
  it("localizes folder-name validation messages in en and zh-CN", () => {
    assert.equal(navigatorModel.validateFolderName("   ", "en"), "Enter a folder name");
    assert.equal(navigatorModel.validateFolderName("   ", "zh-CN"), "请输入文件夹名称");
    assert.equal(navigatorModel.validateFolderName("/abs/path", "en"), "Use a name inside this folder");
    assert.equal(navigatorModel.validateFolderName("~/rel", "zh-CN"), "请输入当前目录下的相对名称");
    assert.equal(navigatorModel.validateFolderName("../escape", "en"), "Invalid folder name");
    assert.equal(navigatorModel.validateFolderName("a/\0/b", "zh-CN"), "文件夹名称无效");
    assert.equal(navigatorModel.validateFolderName("fresh-project", "zh-CN"), null);
  });

  it("localizes Landing Action button labels across live, dormant, and folder targets in en and zh-CN", () => {
    const folderView = { mode: "navigator", target: { type: "folder", row: { absPath: "/tmp/app" }, live: false } };
    assert.deepEqual(navigatorModel.resolveLandingButtons(folderView, "en"), [
      { action: "agent", label: "Start Primary Agent" },
      { action: "terminal", label: "Open Terminal" },
      { action: "sidebar", label: "Add to Sidebar Only" },
    ]);
    assert.deepEqual(navigatorModel.resolveLandingButtons(folderView, "zh-CN"), [
      { action: "agent", label: "启动默认 Agent" },
      { action: "terminal", label: "打开终端" },
      { action: "sidebar", label: "仅添加到侧栏" },
    ]);

    const dormantView = { mode: "switcher", target: { type: "item", item: { kind: "workspace", dormant: true } } };
    assert.deepEqual(navigatorModel.resolveLandingButtons(dormantView, "en"), [
      { action: "agent", label: "Start Primary Agent" },
      { action: "terminal", label: "Open Terminal" },
      { action: "sidebar", label: "Reveal in Sidebar" },
    ]);
    assert.deepEqual(navigatorModel.resolveLandingButtons(dormantView, "zh-CN"), [
      { action: "agent", label: "启动默认 Agent" },
      { action: "terminal", label: "打开终端" },
      { action: "sidebar", label: "在侧栏中显示" },
    ]);

    const liveSessionView = { mode: "switcher", target: { type: "item", item: { kind: "session", dormant: false } } };
    assert.deepEqual(navigatorModel.resolveLandingButtons(liveSessionView, "en"), [
      { action: "agent", label: "Focus Session" },
      { action: "terminal", label: "Open Terminal" },
    ]);
    assert.deepEqual(navigatorModel.resolveLandingButtons(liveSessionView, "zh-CN"), [
      { action: "agent", label: "切换到会话" },
      { action: "terminal", label: "打开终端" },
    ]);

    const liveWorkspaceView = { mode: "switcher", target: { type: "item", item: { kind: "workspace", dormant: false } } };
    assert.deepEqual(navigatorModel.resolveLandingButtons(liveWorkspaceView, "zh-CN"), [
      { action: "agent", label: "切换" },
      { action: "terminal", label: "打开终端" },
    ]);
  });

  it("localizes truncation notices, machine pills, untitled session fallback, and InputState placeholders while preserving remote machine aliases", () => {
    assert.equal(
      navigatorModel.formatTruncationNotice("en"),
      "Showing the first 500 folders — type to filter.",
    );
    assert.equal(
      navigatorModel.formatTruncationNotice("zh-CN"),
      "仅显示前 500 个文件夹 — 输入关键字筛选。",
    );

    const pillsZh = navigatorModel.buildMachinePills({
      runtimeMachines: [{ name: "gpu-box", layout: "ready" }],
      locale: "zh-CN",
    });
    assert.equal(pillsZh[0].id, null);
    assert.equal(pillsZh[0].label, "本机");
    assert.equal(pillsZh[1].label, "gpu-box");

    const itemsZh = navigatorModel.buildSwitcherItems({
      dockContext: {
        workspaces: [],
        sessions: [{ key: "t1", tabId: "t1", workspaceKey: "local:/a", folder: "/a", title: "" }],
      },
      locale: "zh-CN",
    });
    assert.equal(itemsZh[0].label, "会话");
    assert.equal(itemsZh[0].untitled, true);

    const swEn = navigatorModel.resolveSwitcherPlaceholders("en", "switcher");
    const swZh = navigatorModel.resolveSwitcherPlaceholders("zh-CN", "switcher");
    const navZh = navigatorModel.resolveSwitcherPlaceholders("zh-CN", "navigator");
    assert.match(swEn.search, /Search Workspaces/);
    assert.equal(swEn.newFolder, "new-project");
    assert.match(swZh.search, /搜索工作区/);
    assert.notEqual(navZh.search, swZh.search);
    assert.match(navZh.search, /目录路径/);
    assert.equal(swZh.newFolder, "新文件夹名称");
  });

  it("refreshes switcher InputState placeholder on non-tab mode transitions (typing / or ~/, backspace back to switcher, and Tab complete) while preserving value, selection, listeners, and focus", async () => {
    const created = [];
    const createFakeInput = ({ placeholder, value = "" } = {}) => {
      const listeners = { change: [], submit: [] };
      const inst = {
        placeholder,
        _value: value,
        _range: { start: value.length, end: value.length },
        focused: 0,
        released: 0,
        value() {
          return this._value;
        },
        set_value(next) {
          this._value = next;
        },
        selected_range() {
          return { ...this._range };
        },
        set_selected_range(r) {
          this._range = { start: r.start, end: r.end };
        },
        on(event, fn) {
          listeners[event]?.push(fn);
          return true;
        },
        emit(event, ev = {}, cx = {}) {
          for (const fn of listeners[event] ?? []) fn(ev, cx);
        },
        focus() {
          this.focused += 1;
        },
        release() {
          this.released += 1;
          return true;
        },
      };
      created.push(inst);
      return inst;
    };

    const { host } = makeNavigatorHost({
      execImpl: async () => ({
        code: 0,
        stdout: "/Users/alice\n/Users/alice/Projects\napp\n",
        stderr: "",
      }),
    });
    const controller = createArborController(host);
    const nav = controller.createNavigator({ mode: "switcher", machine: null, path: "~" });
    nav.setLocale("zh-CN");
    await nav.start();

    const submitted = [];
    const sw = { nav, input: null, inputLocale: null, inputMode: null, retiredInputs: [] };
    const syncOpts = ({ preserveSelection = false, refocus = false, deferRelease = false } = {}) => ({
      locale: nav.getLocale(),
      mode: nav.view().mode,
      value: nav.inputValue(),
      createInput: createFakeInput,
      preserveSelection,
      refocus,
      deferRelease,
      onChange: (_ev, _cx, input) => {
        nav.setInput(input.value());
        navigatorModel.syncSwitcherSearchInput(sw, syncOpts({ preserveSelection: true, refocus: true, deferRelease: true }));
      },
      onSubmit: (ev) => submitted.push(ev),
    });

    // Initial attach in switcher mode
    assert.equal(navigatorModel.syncSwitcherSearchInput(sw, syncOpts()), true);
    assert.equal(created.length, 1);
    assert.match(sw.input.placeholder, /搜索工作区/);

    // Typing a normal switcher query stays in switcher mode -> no InputState churn
    sw.input.set_value("api");
    sw.input.set_selected_range({ start: 3, end: 3 });
    sw.input.emit("change");
    assert.equal(created.length, 1);

    // Typing "/" switches switcher -> navigator via autoPath, refreshes placeholder, preserves value/selection/focus, and defers release
    const firstInput = sw.input;
    firstInput.set_value("/");
    firstInput.set_selected_range({ start: 1, end: 1 });
    firstInput.emit("change");
    assert.equal(nav.view().mode, "navigator");
    assert.equal(created.length, 2);
    assert.match(sw.input.placeholder, /目录路径/);
    assert.equal(sw.input.value(), "/");
    assert.deepEqual(sw.input.selected_range(), { start: 1, end: 1 });
    assert.equal(sw.input.focused, 1);
    assert.equal(firstInput.released, 0, "replaced input must defer release during its own change dispatch");
    assert.equal(sw.retiredInputs.length, 1);

    // Submit listener stays bound on recreated InputState
    sw.input.emit("submit", { secondary: false });
    assert.equal(submitted.length, 1);

    // Backspacing "/" back to "" switches navigator -> switcher, refreshes placeholder back to switcher
    sw.input.set_value("");
    sw.input.set_selected_range({ start: 0, end: 0 });
    sw.input.emit("change");
    assert.equal(nav.view().mode, "switcher");
    assert.equal(created.length, 3);
    assert.match(sw.input.placeholder, /搜索工作区/);
    assert.equal(sw.input.value(), "");
    assert.deepEqual(sw.input.selected_range(), { start: 0, end: 0 });
    assert.equal(sw.input.focused, 1);

    // Tab complete from switcher transitions to navigator, refreshes placeholder & cursor at end
    nav.complete();
    assert.equal(nav.view().mode, "navigator");
    assert.equal(navigatorModel.syncSwitcherSearchInput(sw, syncOpts({ refocus: true })), true);
    assert.equal(created.length, 4);
    assert.match(sw.input.placeholder, /目录路径/);
    assert.equal(sw.input.focused, 1);
    assert.deepEqual(sw.input.selected_range(), {
      start: nav.inputValue().length,
      end: nav.inputValue().length,
    });

    // Releasing retired inputs cleans up all deferred InputState handles
    navigatorModel.releaseRetiredInputs(sw);
    assert.equal(firstInput.released, 1);
    assert.equal(sw.retiredInputs.length, 0);
  });
});

function makeNavigatorHost({ execImpl, pickFolderResult = null, shared = {} } = {}) {
  const sharedMap = new Map(Object.entries(shared));
  const pickCalls = [];
  const host = {
    home: () => "/Users/alice",
    shared: (k) => sharedMap.get(k),
    setShared: (k, v) => sharedMap.set(k, v),
    run() {},
    async pickFolder(opts) {
      pickCalls.push(opts);
      return pickFolderResult;
    },
    async exec(cmd, args, opts) {
      return execImpl(cmd, args, opts);
    },
  };
  return { host, pickCalls, sharedMap };
}

describe("Arbor Folder Navigator controller localization & error boundary contract", () => {
  it("localizes pickFolder({ prompt }) in zh-CN while preserving the canonical English prompt in en", async () => {
    const { host, pickCalls } = makeNavigatorHost({
      pickFolderResult: "/Users/alice/Projects/app",
      execImpl: async (_cmd, args) => {
        if (args[2] === "arbor-ls") {
          return { code: 0, stdout: "/Users/alice\n/Users/alice/Projects\napp\n", stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    const controller = createArborController(host);
    const nav = controller.createNavigator({ mode: "navigator", machine: null, path: "~" });
    await nav.start();

    await nav.pickSystemFolder();
    assert.deepEqual(pickCalls[0], { prompt: "Choose project folder" });

    nav.setLocale("zh-CN");
    await nav.pickSystemFolder();
    assert.deepEqual(pickCalls[1], { prompt: "选择项目文件夹" });
  });

  it("live-updates machine pills, Landing Action labels, and 500-item truncation notices when locale switches", async () => {
    const names = Array.from({ length: 500 }, (_, i) => `proj-${String(i).padStart(3, "0")}`);
    const { host } = makeNavigatorHost({
      execImpl: async () => ({
        code: 0,
        stdout: ["/Users/alice", "/Users/alice/work", ...names].join("\n") + "\n",
        stderr: "",
      }),
    });
    const controller = createArborController(host);
    const nav = controller.createNavigator({ mode: "navigator", machine: null, path: "~/work" });
    await nav.start();

    let v = nav.view();
    assert.equal(v.machines[0].label, "local");
    assert.equal(v.listing.truncated, true);
    assert.equal(v.listing.truncationNotice, "Showing the first 500 folders — type to filter.");
    assert.deepEqual(v.landingButtons.map((b) => b.label), [
      "Start Primary Agent",
      "Open Terminal",
      "Add to Sidebar Only",
    ]);

    nav.setLocale("zh-CN");
    v = nav.view();
    assert.equal(v.machines[0].label, "本机");
    assert.equal(v.listing.truncationNotice, "仅显示前 500 个文件夹 — 输入关键字筛选。");
    assert.deepEqual(v.landingButtons.map((b) => b.label), [
      "启动默认 Agent",
      "打开终端",
      "仅添加到侧栏",
    ]);
  });

  it("localizes validation, missing-folder, reachability, and mkdir errors while preserving raw CLI stderr and paths verbatim", async () => {
    const rawSshErr = "ssh: connect to host prod-box port 22: Connection refused";
    const rawMkdirErr = "mkdir: /srv/work/new-app: Permission denied";
    let mode = "ok";
    const { host } = makeNavigatorHost({
      execImpl: async (_cmd, args) => {
        if (args[2] === "arbor-ls") {
          if (mode === "missing") return { code: 3, stdout: "/home/dev\n", stderr: "" };
          if (mode === "ssh-throw") {
            const err = new Error("transport failed");
            err.stderr = rawSshErr;
            throw err;
          }
          if (mode === "unreachable-plain") throw new Error("unreachable");
          return { code: 0, stdout: "/home/dev\n/srv/work\napi\n", stderr: "" };
        }
        if (args[2] === "arbor-mkdir") {
          return { code: 1, stdout: "", stderr: `${rawMkdirErr}\n` };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    });

    const controller = createArborController(host);
    const nav = controller.createNavigator({ mode: "navigator", machine: "prod-box", path: "/srv/work" });
    nav.setLocale("zh-CN");
    await nav.start();

    // Validation error live-updates across locales
    assert.equal(await nav.createFolder("  "), false);
    assert.equal(nav.view().newFolder.error, "请输入文件夹名称");
    nav.setLocale("en");
    assert.equal(nav.view().newFolder.error, "Enter a folder name");
    nav.setLocale("zh-CN");

    // mkdir failure preserves raw stderr and path verbatim behind localized wrapper
    assert.equal(await nav.createFolder("new-app"), false);
    const mkdirErrZh = nav.view().newFolder.error;
    assert.equal(mkdirErrZh, `无法在 prod-box 上创建文件夹：${rawMkdirErr}`);
    assert.ok(mkdirErrZh.includes("/srv/work/new-app"));
    assert.ok(mkdirErrZh.includes("Permission denied"));

    // Missing directory notice (exit 3, no stderr)
    mode = "missing";
    await nav.navigateTo("/srv/work/does-not-exist");
    assert.equal(nav.view().listing.error, "文件夹不存在");

    // Unreachable remote machine with raw ssh stderr preserved verbatim
    mode = "ssh-throw";
    await nav.navigateTo("/srv/work");
    assert.equal(nav.view().listing.error, `无法连接到 prod-box：${rawSshErr}`);

    // Unreachable remote machine without stderr uses pure localized message preserving alias
    mode = "unreachable-plain";
    await nav.navigateTo("/srv/work");
    assert.equal(nav.view().listing.error, "无法连接到 prod-box");
  });
});

describe("Arbor Quick Switcher / Folder Navigator view localization & <= 800 line contract", () => {
  it("verifies every translation key referenced in switcher/navigator views and core modules exists in en", () => {
    const sidebarDir = path.join(arborDir, "mods", "arbor-sidebar");
    const filesToScan = [
      path.join(sidebarDir, "switcher-dialog.js"),
      path.join(sidebarDir, "switcher-rows.js"),
      path.join(sidebarDir, "core", "navigator.js"),
      path.join(sidebarDir, "core", "navigator-model.js"),
    ];
    const enKeys = new Set(Object.keys(LOCALE_CATALOGS.en));
    const missing = [];
    const referenced = new Set();

    for (const file of filesToScan) {
      assert.equal(fs.existsSync(file), true, `expected ${path.relative(arborDir, file)} to exist`);
      const src = fs.readFileSync(file, "utf8");
      for (const m of src.matchAll(/\b(?:tr(?:\.t)?\s*\(\s*|t\s*\([^,]+,\s*)["']([a-z][a-zA-Z0-9_.-]+)["']/g)) {
        referenced.add(m[1]);
        if (!enKeys.has(m[1])) missing.push(`${path.relative(arborDir, file)}: ${m[1]}`);
      }
      for (const m of src.matchAll(/["']((?:switcher|navigator)\.[a-zA-Z0-9_.-]+)["']/g)) {
        referenced.add(m[1]);
        if (!enKeys.has(m[1])) missing.push(`${path.relative(arborDir, file)}: ${m[1]}`);
      }
    }

    const catalogScopedKeys = [...enKeys].filter((k) => k.startsWith("switcher.") || k.startsWith("navigator."));
    const unused = catalogScopedKeys.filter((k) => !referenced.has(k));

    assert.ok(referenced.size >= 40, `expected >= 40 localized key references, found ${referenced.size}`);
    assert.deepEqual(missing, [], `missing translation keys:\n${missing.join("\n")}`);
    assert.deepEqual(unused, [], `unused switcher/navigator catalog keys:\n${unused.join("\n")}`);
  });

  it("extracts switcher-rows.js so every switcher view module stays <= 800 lines, wires live locale & localized InputState placeholders, and removes hardcoded English UI strings", () => {
    const sidebarDir = path.join(arborDir, "mods", "arbor-sidebar");
    const dialogSrc = fs.readFileSync(path.join(sidebarDir, "switcher-dialog.js"), "utf8");
    const rowsSrc = fs.readFileSync(path.join(sidebarDir, "switcher-rows.js"), "utf8");

    assert.equal(dialogSrc.split("\n").length <= 800, true, "switcher-dialog.js must stay <= 800 lines");
    assert.equal(rowsSrc.split("\n").length <= 800, true, "switcher-rows.js must stay <= 800 lines");

    // Live controller.registry.getSettings() locale + nav.setLocale wiring + localized InputState placeholders (never inside renderSwitcherDialog)
    assert.match(dialogSrc, /controller\?\.registry\?\.getSettings\?\.\(\)\?\.locale/);
    assert.equal(dialogSrc.includes("SETTINGS_SHARED_KEY"), false, "switcher-dialog.js should rely on controller.registry.getSettings() instead of duplicating shared settings lookup");
    assert.match(dialogSrc, /nav\.setLocale\(/);
    assert.match(dialogSrc, /syncSwitcherSearchInput/);
    assert.equal(rowsSrc.includes("switcherStatusPill"), false, "switcher-rows.js should reuse statusPill from sidebar-widgets.js");
    assert.match(rowsSrc, /import\s*\{\s*statusPill\s*\}\s*from\s*"\.\/sidebar-widgets\.js"/);
    const renderBodyStart = dialogSrc.indexOf("export function renderSwitcherDialog(");
    assert.ok(renderBodyStart > 0);
    const renderSection = dialogSrc.slice(renderBodyStart);
    assert.equal(renderSection.includes("InputState.new("), false, "InputState.new must never be called in renderSwitcherDialog");

    // Uses pixel line_height strings for wrapped copy
    assert.match(rowsSrc, /\.line_height\("16px"\)/);

    const combined = `${dialogSrc}\n${rowsSrc}`;
    for (const forbidden of [
      '"Quick Switcher"',
      '"Folder Navigator"',
      '"Start Primary Agent"',
      '"Open Terminal"',
      '"Add to Sidebar Only"',
      '"Reveal in Sidebar"',
      '"Focus Session"',
      '"New Folder…"',
      '"System Picker…"',
      '"Listing…"',
      '"Hide dot-folders"',
      '"Show dot-folders"',
      '"No matches.',
      "(this folder)",
      '"Could not list this folder."',
      '"Search Workspaces',
      '"new-project"',
      '"Creating…"',
      '"Create"',
      '"Cancel"',
      '"Untitled"',
    ]) {
      assert.equal(combined.includes(forbidden), false, `switcher views still hardcode ${forbidden}`);
    }
  });
});
