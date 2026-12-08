import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCALE_CATALOGS } from "../mods/arbor-toast/core/i18n.js";
import {
  formatBlockedKind,
  resolveToastViewModel,
} from "../mods/arbor-toast/core/toast-model.js";
import {
  buildCollapsedToastPayload,
  executePeekFocus,
  executePeekHc,
  resolvePeekBodyViewModel,
  resolvePeekHeaderViewModel,
} from "../mods/arbor-toast/core/peek-window.js";

describe("arbor-toast i18n — Toast cards & remote login localization (en / zh-CN)", () => {
  it("matches Herdr raw English remote-login payload in zh-CN while localizing card title/CTAs and preserving hc command", () => {
    const rawLoginProps = {
      title: "Remote machine",
      body: "devbox-01 needs login; run hc machine login devbox-01",
      level: "warning",
      overlay: "ov-login",
    };

    const enVm = resolveToastViewModel(rawLoginProps, { locale: "en" });
    assert.equal(enVm.kind, "login");
    assert.equal(enVm.machine, "devbox-01");
    assert.equal(enVm.title, "devbox-01 needs a login: run");
    assert.equal(enVm.command, "hc machine login devbox-01");
    assert.equal(enVm.copyLabel, "Copy");
    assert.equal(enVm.copiedLabel, "Copied");
    assert.equal(enVm.dismissTooltip, "Dismiss");

    const zhVm = resolveToastViewModel(rawLoginProps, { locale: "zh-CN" });
    assert.equal(zhVm.kind, "login");
    assert.equal(zhVm.machine, "devbox-01");
    assert.equal(zhVm.title, "devbox-01 需要登录：请运行");
    assert.equal(zhVm.command, "hc machine login devbox-01");
    assert.equal(zhVm.copyLabel, "复制");
    assert.equal(zhVm.copiedLabel, "已复制");
    assert.equal(zhVm.dismissTooltip, "关闭");
  });

  it("localizes blocked, done, working, idle, and ended Session toasts in zh-CN while leaving agent titles, OSC 7501 prompt text, and compact durations untouched", () => {
    assert.equal(formatBlockedKind("permission"), "Permission");
    assert.equal(formatBlockedKind("permission", "zh-CN"), "权限确认");
    assert.equal(formatBlockedKind("question", "zh-CN"), "提问");
    assert.equal(formatBlockedKind("auth", "zh-CN"), "身份验证");
    assert.equal(formatBlockedKind("authentication", "zh-CN"), "身份验证");
    assert.equal(formatBlockedKind("approval", "zh-CN"), "审批");

    // Blocked with OSC 7501 kind + English prefix in raw msg -> localized chip, stripped prefix, raw prompt untouched
    const blockedOscVm = resolveToastViewModel(
      {
        title: "Claude Code",
        body: "arbor · Needs you",
        level: "warning",
        action: { name: "pane.focus", args: { pane: "p1" } },
        overlay: "ov-1",
      },
      {
        locale: "zh-CN",
        spaces: [{ id: "s1", name: "arbor", folder: "/repo", tabs: [{ id: "tab1", status: "blocked" }] }],
        panes: [{ pane: "p1", terminal: "t1", tab: "tab1", cwd: "/repo", status: "blocked", title: "Implement OAuth PKCE" }],
        terminals: [
          {
            address: "t1",
            status: "blocked",
            report: { kind: "permission", msg: "Permission: Allow bash: git status" },
          },
        ],
      },
    );
    assert.equal(blockedOscVm.kind, "session");
    assert.equal(blockedOscVm.chipLabel, "权限确认");
    assert.equal(blockedOscVm.detailText, "Allow bash: git status");
    assert.equal(blockedOscVm.sessionTitle, "Implement OAuth PKCE");
    assert.equal(blockedOscVm.peekLabel, "速览");
    assert.equal(blockedOscVm.peekTooltip, "速览会话");
    assert.equal(blockedOscVm.dismissTooltip, "关闭");
    assert.equal(blockedOscVm.primaryLabel, undefined);

    // Blocked without OSC kind/msg -> Needs you -> 待处理, Waiting for your response -> 等待你的回复
    const blockedFallbackVm = resolveToastViewModel(
      {
        title: "Codex",
        body: "arbor · Needs you",
        level: "warning",
        action: { name: "pane.focus", args: { pane: "p1" } },
      },
      {
        spaces: [{ id: "s1", name: "arbor", folder: "/repo", tabs: [{ id: "tab1", status: "blocked" }] }],
        panes: [{ pane: "p1", terminal: "t2", tab: "tab1", cwd: "/repo", status: "blocked", title: "Run migration" }],
        terminals: [{ address: "t2", status: "blocked", status_ms: 500 }],
      },
      "zh-CN",
    );
    assert.equal(blockedFallbackVm.chipLabel, "待处理");
    assert.equal(blockedFallbackVm.detailText, "等待你的回复");

    // Done with duration + turns -> 已完成, 耗时 2m 完成 · 4 轮
    const now = 1_700_000_125_000;
    const doneWithTurnsVm = resolveToastViewModel(
      {
        title: "Antigravity",
        body: "arbor · Done",
        level: "success",
        action: { name: "pane.focus", args: { pane: "p5" } },
      },
      {
        locale: "zh-CN",
        now,
        spaces: [{ id: "s5", name: "arbor", folder: "/repo", tabs: [{ id: "tab5", status: "done", working_since: now - 125_000, changed_at: now - 1_000 }] }],
        panes: [{ pane: "p5", terminal: "t5", tab: "tab5", cwd: "/repo", status: "done", title: "Ship i18n" }],
        terminals: [{ address: "t5", status: "done", turn: 4 }],
      },
    );
    assert.equal(doneWithTurnsVm.chipLabel, "已完成");
    assert.equal(doneWithTurnsVm.elapsedLabel, "2m");
    assert.equal(doneWithTurnsVm.detailText, "耗时 2m 完成 · 4 轮");

    // Done without duration -> Ready for review -> 已就绪，可查看
    const donePlainVm = resolveToastViewModel(
      {
        title: "Claude Code",
        body: "Done",
        level: "success",
        action: { name: "pane.focus", args: { pane: "p6" } },
      },
      {
        locale: "zh-CN",
        spaces: [{ id: "s6", name: "arbor", folder: "/repo", tabs: [{ id: "tab6", status: "done" }] }],
        panes: [{ pane: "p6", terminal: null, tab: "tab6", cwd: "/repo", status: "done", title: "Write tests" }],
        terminals: [],
      },
    );
    assert.equal(donePlainVm.chipLabel, "已完成");
    assert.equal(donePlainVm.detailText, "已就绪，可查看");

    // Working / Idle / Ended preview sessions
    const workingVm = resolveToastViewModel(
      { previewSession: { status: "working", workspaceName: "arbor", sessionTitle: "Build", terminal: "t9" } },
      { locale: "zh-CN" },
    );
    assert.equal(workingVm.chipLabel, "运行中");
    assert.equal(workingVm.detailText, "后台运行中");

    const idleVm = resolveToastViewModel(
      { previewSession: { status: "idle", workspaceName: "arbor", sessionTitle: "Shell", terminal: "t9" } },
      { locale: "zh-CN" },
    );
    assert.equal(idleVm.chipLabel, "空闲");
    assert.equal(idleVm.detailText, "实时终端");

    const endedVm = resolveToastViewModel(
      { previewSession: { status: "ended", workspaceName: "arbor", sessionTitle: "Old job", terminal: "t9" } },
      { locale: "zh-CN" },
    );
    assert.equal(endedVm.chipLabel, "已结束");
    assert.equal(endedVm.detailText, "会话已退出");
  });
});

describe("arbor-toast i18n — PiP Peek Window header & body localization (en / zh-CN)", () => {
  it("localizes Peek Header status chips and action labels/tooltips live on locale switch while keeping compact timers & ADR 0005 close-before-focus ordering", () => {
    const now = 1_700_000_180_000;
    const headerProps = {
      role: "peek-header",
      overlay: "ov-peek-1",
      terminal: "t7",
      workspaceKey: "local:/Users/dev/my-app",
      workspaceName: "my-app",
      branch: "i18n-67",
      sessionTitle: "Localize Peek Window",
      spaceId: "s1",
      tabId: "tab1",
      paneId: "p7",
      status: "blocked",
    };

    const baseSnap = {
      now,
      spaces: [{ id: "s1", name: "my-app", folder: "/Users/dev/my-app", branch: "i18n-67", tabs: [{ id: "tab1", status: "blocked" }] }],
      panes: [{ pane: "p7", terminal: "t7", tab: "tab1", cwd: "/Users/dev/my-app", branch: "i18n-67", status: "blocked", title: "[ ! ] Localize Peek Window" }],
      terminals: [{ address: "t7", status: "blocked", status_ms: now - 45_000, report: { kind: "permission" } }],
    };

    const enHeader = resolvePeekHeaderViewModel(headerProps, { ...baseSnap, locale: "en" });
    assert.equal(enHeader.statusLabel, "Needs you");
    assert.equal(enHeader.elapsedLabel, "45s");
    assert.equal(enHeader.focusTooltip, "Focus Session in Workspace");
    assert.equal(enHeader.collapseTooltip, "Collapse to toast");
    assert.equal(enHeader.closeTooltip, "Close Peek Window");

    // Live switch to zh-CN updates the same open overlay props immediately
    const zhHeader = resolvePeekHeaderViewModel(headerProps, { ...baseSnap, locale: "zh-CN" });
    assert.equal(zhHeader.statusLabel, "待处理");
    assert.equal(zhHeader.elapsedLabel, "45s");
    assert.equal(zhHeader.sessionTitle, "Localize Peek Window");
    assert.equal(zhHeader.focusTooltip, "在工作区中跳转到该会话");
    assert.equal(zhHeader.collapseTooltip, "收起为通知");
    assert.equal(zhHeader.closeTooltip, "关闭速览小窗");

    // Working / Done / Idle / Ended header status labels in zh-CN
    assert.equal(
      resolvePeekHeaderViewModel(headerProps, {
        ...baseSnap,
        locale: "zh-CN",
        terminals: [{ address: "t7", status: "working", status_ms: now - 120_000 }],
      }).statusLabel,
      "运行中",
    );
    assert.equal(
      resolvePeekHeaderViewModel(headerProps, {
        ...baseSnap,
        locale: "zh-CN",
        terminals: [{ address: "t7", status: "done", duration_ms: 90_000 }],
      }).statusLabel,
      "已完成",
    );
    assert.equal(
      resolvePeekHeaderViewModel(headerProps, {
        ...baseSnap,
        locale: "zh-CN",
        terminals: [{ address: "t7", status: "idle" }],
      }).statusLabel,
      "空闲",
    );
    assert.equal(
      resolvePeekHeaderViewModel(headerProps, {
        ...baseSnap,
        locale: "zh-CN",
        terminals: [{ address: "t7", state: "finished" }],
      }).statusLabel,
      "已结束",
    );

    // ADR 0005 close-before-focus ordering preserved identically when triggered from zh-CN header VM
    const calls = [];
    executePeekFocus(zhHeader.overlayId, zhHeader, {
      closeOverlay: (id) => calls.push(["closeOverlay", id]),
      run: (cmd, args) => calls.push(["run", cmd, args]),
    });
    assert.deepEqual(calls, [
      ["closeOverlay", "ov-peek-1"],
      ["run", "space.select", { id: "s1" }],
      ["run", "tab.select", { id: "tab1" }],
      ["run", "pane.focus", { pane: "p7" }],
    ]);

    // Collapsing a blocked zh-CN Peek Window without explicit OSC msg does NOT bake Chinese fallback into oscMsg
    const collapsed = buildCollapsedToastPayload(zhHeader);
    assert.equal(collapsed.previewSession.oscMsg, null);
    assert.equal(collapsed.previewSession.allowTailRead, true);
    const restoredInEn = resolveToastViewModel(collapsed, { locale: "en" });
    assert.equal(restoredInEn.chipLabel, "Permission");
    assert.equal(restoredInEn.detailText, "Waiting for your response");
    const restoredInZh = resolveToastViewModel(collapsed, { locale: "zh-CN" });
    assert.equal(restoredInZh.chipLabel, "权限确认");
    assert.equal(restoredInZh.detailText, "等待你的回复");
  });

  it("localizes the quick-reply body's blocked prompt, composer labels and send errors while keeping hc payloads and raw stderr verbatim", async () => {
    const snap = {
      now: 1_700_000_200_000,
      panes: [{ pane: "p7", terminal: "vps/t7", tab: "tab1", status: "blocked" }],
      terminals: [{ address: "vps/t7", status: "blocked", report: { kind: "permission", msg: "Allow npm test?" } }],
    };
    const bodyZh = resolvePeekBodyViewModel({ role: "peek-body", overlay: "ov-1", terminal: "vps/t7" }, snap, "zh-CN");
    assert.equal(bodyZh.locale, "zh-CN");
    assert.equal(bodyZh.blockedKindLabel, "权限确认");
    assert.equal(bodyZh.blockedMessage, "Allow npm test?");

    const zh = LOCALE_CATALOGS["zh-CN"];
    assert.equal(zh["peek.body.placeholder.reply"], "回复…");
    assert.equal(zh["peek.body.approve"], "批准");
    assert.equal(zh["peek.body.reject"], "拒绝");
    for (const gone of ["peek.body.showFull", "peek.footer.liveTerminal", "peek.quickKey.enter.label"]) {
      assert.equal(gone in LOCALE_CATALOGS.en, false, `${gone} must be removed`);
    }

    const calls = [];
    const ok = await executePeekHc(
      [["send", "--", "vps/t7", "继续"]],
      { hc: async (args) => (calls.push(args), { code: 0 }) },
      { checking: false, hasWindow: true, locale: "zh-CN" },
    );
    assert.equal(ok.ok, true);
    assert.deepEqual(calls, [["send", "--", "vps/t7", "继续"]]);

    const raw = await executePeekHc(
      [["keys", "t7", "enter"]],
      { hc: async () => ({ code: 1, stderr: "terminal t7 not found" }) },
      { checking: false, hasWindow: true, locale: "zh-CN" },
    );
    assert.equal(raw.error, "terminal t7 not found");
    const exited = await executePeekHc(
      [["keys", "t7", "enter"]],
      { hc: async () => ({ code: 2, stderr: "" }) },
      { checking: false, hasWindow: true, locale: "zh-CN" },
    );
    assert.equal(exited.error, "hc 退出（2）");
    assert.equal((await executePeekHc([], { hc: async () => ({ code: 0 }) }, { locale: "zh-CN" })).error, "发送失败");
  });
});

describe("arbor-toast i18n — View wiring, warm shared locale hydration & static key-reference contract", () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const arborDir = path.resolve(__dirname, "..");
  const toastModDir = path.join(arborDir, "mods", "arbor-toast");

  it("wires warm frame-1 and live readSharedLocale(herdr) into main.js and removes hardcoded English UI literals from Toast & Peek views", () => {
    const mainSrc = fs.readFileSync(path.join(toastModDir, "main.js"), "utf8");
    const cardsSrc = fs.readFileSync(path.join(toastModDir, "toast-cards.js"), "utf8");
    const headerSrc = fs.readFileSync(path.join(toastModDir, "peek-header.js"), "utf8");
    const bodySrc = fs.readFileSync(path.join(toastModDir, "peek-body.js"), "utf8");
    const sessionSrc = fs.readFileSync(path.join(toastModDir, "peek-body-session.js"), "utf8");

    // Every view file stays well within the 800-line cap
    for (const [name, src] of [
      ["main.js", mainSrc],
      ["toast-cards.js", cardsSrc],
      ["peek-header.js", headerSrc],
      ["peek-body.js", bodySrc],
      ["peek-body-session.js", sessionSrc],
    ]) {
      assert.equal(src.split("\n").length <= 800, true, `${name} must stay <= 800 lines`);
    }

    // Warm frame-1 + live shared("herdr-works.arbor.settings") hydration in main.js
    assert.match(mainSrc, /readSharedLocale/);
    assert.match(mainSrc, /this\.locale\s*=\s*readSharedLocale\(herdr\)/);
    assert.match(sessionSrc, /locale:\s*readSharedLocale\(herdr\)/);

    // Wrapped multi-line toast nodes use pixel string line-height for CJK safety
    assert.match(cardsSrc, /\.line_height\("16px"\)/);

    // No hardcoded English UI chrome literals remain in Toast/Peek view renderers
    for (const forbidden of ['"Peek Session"', '"Peek"', '"Copied"', '"Copy"']) {
      assert.equal(cardsSrc.includes(forbidden), false, `toast-cards.js still hardcodes ${forbidden}`);
    }
    for (const forbidden of [
      '"Focus ↗"',
      '"Focus Session in Workspace"',
      '"Collapse to toast"',
      '"Close Peek Window"',
    ]) {
      assert.equal(headerSrc.includes(forbidden), false, `peek-header.js still hardcodes ${forbidden}`);
    }
    for (const forbidden of ['"Reply…"', '"Approve"', '"Reject"', '"Working"', '"Send (Enter)"', '"No reply yet"']) {
      assert.equal(bodySrc.includes(forbidden), false, `peek-body.js still hardcodes ${forbidden}`);
      assert.equal(sessionSrc.includes(forbidden), false, `peek-body-session.js still hardcodes ${forbidden}`);
    }
  });

  it("verifies every translation key referenced in arbor-toast views & core modules exists in en and zh-CN catalogs", () => {
    const filesToScan = [
      path.join(toastModDir, "main.js"),
      path.join(toastModDir, "toast-cards.js"),
      path.join(toastModDir, "peek-header.js"),
      path.join(toastModDir, "peek-body.js"),
      path.join(toastModDir, "peek-body-session.js"),
      path.join(toastModDir, "core", "toast-model.js"),
      path.join(toastModDir, "core", "toast-snippets.js"),
      path.join(toastModDir, "core", "peek-window.js"),
    ];
    const enKeys = new Set(Object.keys(LOCALE_CATALOGS.en));
    const zhKeys = new Set(Object.keys(LOCALE_CATALOGS["zh-CN"]));
    const missing = [];
    let checked = 0;

    for (const file of filesToScan) {
      const src = fs.readFileSync(file, "utf8");
      for (const m of src.matchAll(/\b(?:tr(?:\.t)?\s*\(\s*|t\s*\([^,]+,\s*)["']([a-z][a-z0-9_.-]+)["']/g)) {
        checked += 1;
        if (!enKeys.has(m[1]) || !zhKeys.has(m[1])) {
          missing.push(`${path.relative(arborDir, file)}: ${m[1]}`);
        }
      }
      for (const m of src.matchAll(/\b(?:tr\.count\s*\(\s*|formatCount\s*\([^,]+,\s*)["']([a-z][a-z0-9_.-]+)["']/g)) {
        checked += 1;
        if (
          !enKeys.has(`${m[1]}.one`) ||
          !enKeys.has(`${m[1]}.other`) ||
          !zhKeys.has(`${m[1]}.one`) ||
          !zhKeys.has(`${m[1]}.other`)
        ) {
          missing.push(`${path.relative(arborDir, file)}: ${m[1]}.one/.other`);
        }
      }
      for (const m of src.matchAll(/["']((?:toast|peek)\.[a-z0-9_.-]+)["']/g)) {
        if (enKeys.has(m[1]) || zhKeys.has(m[1])) {
          checked += 1;
          if (!enKeys.has(m[1]) || !zhKeys.has(m[1])) {
            missing.push(`${path.relative(arborDir, file)}: ${m[1]}`);
          }
        }
      }
    }

    assert.ok(checked >= 35, `expected >= 35 localized key references in arbor-toast, found ${checked}`);
    assert.deepEqual(missing, [], `missing translation keys:\n${missing.join("\n")}`);
  });
});
