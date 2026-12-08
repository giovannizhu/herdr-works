import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  WINDOWS_EXEC_TIMEOUT_MS,
  createSystemNotifier,
} from "../mods/arbor-toast/core/system-notify.js";

const POWERSHELL_FALLBACK_AUMID =
  "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

/**
 * Independent ground-truth decoder for PowerShell `-EncodedCommand` (UTF-16LE Base64).
 */
function decodeEncodedCommand(base64) {
  assert.equal(typeof base64, "string");
  assert.match(base64, /^[A-Za-z0-9+/]+={0,2}$/);
  assert.equal(base64.length % 4, 0);
  const bytes = Buffer.from(base64, "base64");
  assert.equal(bytes.length % 2, 0, "UTF-16LE byte stream must have even length");
  return bytes.toString("utf16le");
}

function extractDecodedToastXml(script) {
  const match = script.match(
    /^\$xmlText = \[System\.Text\.Encoding\]::Unicode\.GetString\(\[System\.Convert\]::FromBase64String\('([A-Za-z0-9+/=]+)'\)\)$/m,
  );
  assert.ok(
    match,
    "expected $xmlText to be decoded via UTF-16LE FromBase64String rather than raw string interpolation",
  );
  return decodeEncodedCommand(match[1]);
}

/**
 * 1-to-1 fake host port matching Herdr's `herdr.d.ts` for Windows / WSL scenarios.
 */
function createWindowsFakeHost(overrides = {}) {
  const sharedMap = new Map(Object.entries(overrides.shared ?? {}));
  const execCalls = [];
  const notifyCalls = [];

  let isChecking = overrides.checking ?? false;
  let winState =
    overrides.window !== undefined
      ? overrides.window
      : {
          platform: "windows",
          titlebar: "system",
          buttons: true,
          maximized: false,
          fullscreen: false,
          active: false,
          visible: true,
        };
  let hostSettings = overrides.settings ?? {};
  let nowMs = overrides.now ?? 20_000;

  const liveSpaces = overrides.spaces ?? [
    {
      id: "sp-win-1",
      index: 1,
      name: "my-app",
      named: false,
      folder: "C:\\Users\\alice\\Projects\\my-app",
      machine: null,
      branch: "feat/arbor-notify-94",
      active: true,
      status: "blocked",
      tabs: [
        {
          id: "tab-win-1",
          index: 1,
          name: "Claude Code",
          named: false,
          active: true,
          status: "blocked",
          panes: 1,
          zoomed: false,
          settled: false,
          settled_at: null,
          changed_at: 19_000,
          working_since: 12_000,
        },
      ],
    },
  ];
  const livePanes = overrides.panes ?? [
    {
      pane: "p-win-1",
      terminal: "t-win-1",
      tab: "tab-win-1",
      title: "Approve WinRT toast bridge",
      name: null,
      cwd: "C:\\Users\\alice\\Projects\\my-app",
      branch: "feat/arbor-notify-94",
      status: "blocked",
      app: "claude-code",
      program: {
        key: "claude",
        name: "Claude Code",
        icon: null,
        tint: true,
        tile: null,
        color: null,
        shell: false,
        agent: true,
      },
      focused: true,
      zoomed: false,
      movable: false,
      program_background: null,
    },
  ];
  const liveAgents = overrides.agents ?? [
    {
      address: "t-win-1",
      pane: "p-win-1",
      space: "sp-win-1",
      space_name: "my-app",
      tab: "tab-win-1",
      tab_index: 1,
      tab_name: "Claude Code",
      status: "blocked",
      since: 19_000,
      app: "claude-code",
      program: livePanes[0].program,
      title: "Approve WinRT toast bridge",
      pane_name: null,
      seq: 1,
      pinned: false,
      focused: true,
    },
  ];
  const liveTerminals = overrides.terminals ?? [
    {
      address: "t-win-1",
      status: "blocked",
      report: "Allow PowerShell toast script?",
      program: livePanes[0].program,
      selection: null,
    },
  ];

  const execHandler =
    overrides.exec ??
    (async () => ({
      code: 0,
      stdout: "",
      stderr: "",
    }));

  const host = {
    window() {
      return winState;
    },
    checking() {
      return isChecking;
    },
    shared(key) {
      return sharedMap.get(key);
    },
    setShared(key, value) {
      sharedMap.set(key, value);
      return null;
    },
    settings() {
      return hostSettings;
    },
    spaces() {
      return liveSpaces;
    },
    panes() {
      return livePanes;
    },
    agents() {
      return liveAgents;
    },
    terminals() {
      return liveTerminals;
    },
    home() {
      return overrides.home ?? "C:\\Users\\alice";
    },
    terminalRows() {
      return null;
    },
    notify(n) {
      notifyCalls.push(n);
      return `n-${notifyCalls.length}`;
    },
    exec:
      overrides.omitExec
        ? undefined
        : async (command, args = [], options = undefined) => {
            execCalls.push({ command, args: [...args], options });
            return execHandler(command, args, options);
          },
  };

  return {
    host,
    execCalls,
    notifyCalls,
    now: () => nowMs,
    advance(ms) {
      nowMs += ms;
    },
    setWindow(next) {
      winState = next;
    },
    setSettings(next) {
      hostSettings = next;
    },
    setChecking(next) {
      isChecking = next;
    },
    setShared(key, value) {
      sharedMap.set(key, value);
    },
  };
}

describe("System Notification Windows & WSL WinRT bridge", () => {
  it("invokes powershell.exe with hidden -EncodedCommand and 8s timeout on both native Windows and Windows + WSL", async () => {
    const scenarios = [
      { label: "native Windows (no wsl key)", settings: {} },
      { label: "native Windows (wsl: null)", settings: { wsl: null } },
      { label: "native Windows (wsl: false)", settings: { wsl: false } },
      { label: "Windows + WSL (Ubuntu)", settings: { wsl: "Ubuntu" } },
    ];

    for (const scenario of scenarios) {
      const fake = createWindowsFakeHost({ settings: scenario.settings });
      const notifier = createSystemNotifier(fake.host, { now: fake.now });

      const result = await notifier.notify({
        title: "Claude Code needs input",
        body: "Allow PowerShell toast script?",
        action: { name: "pane.focus", args: { pane: "p-win-1" } },
      });

      assert.equal(result.ok, true, `${scenario.label}: expected ok=true`);
      assert.equal(result.state, "sent", `${scenario.label}: expected state=sent`);
      assert.equal(result.backend, "powershell-winrt", `${scenario.label}: expected powershell-winrt`);
      assert.equal(result.reason, null, `${scenario.label}: expected reason=null`);

      assert.equal(fake.execCalls.length, 1, `${scenario.label}: expected exactly one exec call`);
      const call = fake.execCalls[0];
      assert.equal(call.command, "powershell.exe");
      assert.deepEqual(call.args.slice(0, 5), [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-EncodedCommand",
      ]);
      assert.equal(call.args.length, 6);
      assert.deepEqual(call.options, { timeout: WINDOWS_EXEC_TIMEOUT_MS });
      assert.equal(call.options.timeout, 8_000);
      assert.equal("on" in call.options, false);

      const script = decodeEncodedCommand(call.args[5]);
      assert.match(script, /ToastNotificationManager/);
      const decodedXml = extractDecodedToastXml(script);
      assert.match(decodedXml, /ToastGeneric/);
      assert.ok(script.includes(POWERSHELL_FALLBACK_AUMID));
    }
  });

  it("builds valid WinRT ToastGeneric XML with silent audio, omits empty text lines, and resolves Herdr AUMID with PowerShell fallback", async () => {
    const fake = createWindowsFakeHost({
      window: {
        platform: "windows",
        titlebar: "system",
        buttons: true,
        maximized: false,
        fullscreen: false,
        active: false,
        visible: false, // minimized on Windows still dispatches
      },
    });
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    // 1. Session blocked -> 3 <text> lines (title, subtitle, body)
    const rSession = await notifier.notify({
      title: "Claude Code needs input",
      body: "Allow PowerShell toast script?",
      action: { name: "pane.focus", args: { pane: "p-win-1" } },
    });
    assert.equal(rSession.ok, true);

    const sessionScript = decodeEncodedCommand(fake.execCalls[0].args[5]);
    assert.match(
      sessionScript,
      /\[Windows\.UI\.Notifications\.ToastNotificationManager,\s*Windows\.UI\.Notifications,\s*ContentType\s*=\s*WindowsRuntime\]/,
    );
    assert.match(
      sessionScript,
      /\[Windows\.UI\.Notifications\.ToastNotification,\s*Windows\.UI\.Notifications,\s*ContentType\s*=\s*WindowsRuntime\]/,
    );
    assert.match(
      sessionScript,
      /\[Windows\.Data\.Xml\.Dom\.XmlDocument,\s*Windows\.Data\.Xml\.Dom\.XmlDocument,\s*ContentType\s*=\s*WindowsRuntime\]/,
    );
    assert.match(sessionScript, /Get-StartApps[\s\S]*\*Herdr\*/);
    assert.match(sessionScript, /AppUserModelId[\s\S]*\*Herdr\*/);
    assert.ok(sessionScript.includes(`'${POWERSHELL_FALLBACK_AUMID}'`));
    assert.match(sessionScript, /CreateToastNotifier\(\$appId\)\.Show\(\$toast\)/);
    assert.match(sessionScript, /CreateToastNotifier\(\$fallbackAppId\)\.Show\(\$toast\)/);

    const sessionXml = extractDecodedToastXml(sessionScript);
    assert.match(
      sessionXml,
      /^<toast><visual><binding template="ToastGeneric">(<text>[^<]*<\/text>){3}<\/binding><\/visual><audio silent="true"\/><\/toast>$/,
    );
    assert.ok(sessionXml.includes('<audio silent="true"/>'));
    assert.equal(sessionXml.includes("ms-winsoundevent"), false);

    const sessionTexts = [...sessionXml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]);
    assert.equal(sessionTexts.length, 3);
    assert.match(sessionTexts[0], /my-app/);
    assert.match(sessionTexts[1], /Approve WinRT toast bridge/);
    assert.match(sessionTexts[2], /Allow PowerShell toast script\?/);

    // 2. Generic warning with title + body (no subtitle) -> 2 <text> lines
    const rWarn = await notifier.notify({
      title: "Disk space low",
      body: "Less than 2 GB free on C:",
      level: "warning",
    });
    assert.equal(rWarn.ok, true);
    const warnXml = extractDecodedToastXml(decodeEncodedCommand(fake.execCalls[1].args[5]));
    const warnTexts = [...warnXml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]);
    assert.deepEqual(warnTexts, ["Disk space low", "Less than 2 GB free on C:"]);

    // 3. Generic error with empty body -> 1 <text> line
    const rErr = await notifier.notify({
      title: "Connection lost",
      body: "",
      level: "error",
    });
    assert.equal(rErr.ok, true);
    const errXml = extractDecodedToastXml(decodeEncodedCommand(fake.execCalls[2].args[5]));
    const errTexts = [...errXml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]);
    assert.deepEqual(errTexts, ["Connection lost"]);
  });

  it("escapes XML entities, neutralizes PowerShell injection, strips invalid control chars, preserves CJK/emoji, and encodes UTF-16LE Base64 without Node Buffer", async () => {
    const fake = createWindowsFakeHost({
      settings: { wsl: "Ubuntu-24.04" },
      shared: { "herdr-works.arbor.settings": { locale: "zh-CN", systemNotifications: true } },
    });
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    const hostileTitle = `告警 & <script> "quote" 'single' $(calc.exe) $env:PATH \u0000\u0007\u001b\u0081\uFFFE\uD800`;
    const hostileBody = "中文测试 · 日本語テスト · 한국어 · 🚀 `n '; Remove-Item -Recurse C:\\; ' <tag>&\"'\r\nsecond line ignored";

    // Prove zero dependency on Node's Buffer global inside the GPUI JS VM.
    const SavedBuffer = globalThis.Buffer;
    let result;
    try {
      globalThis.Buffer = undefined;
      result = await notifier.notify({
        title: hostileTitle,
        body: hostileBody,
        level: "error",
      });
    } finally {
      globalThis.Buffer = SavedBuffer;
    }

    assert.equal(result.ok, true);
    assert.equal(fake.execCalls.length, 1);

    const script = decodeEncodedCommand(fake.execCalls[0].args[5]);
    const xml = extractDecodedToastXml(script);

    const texts = [...xml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]);
    assert.equal(texts.length, 2);

    // Verify strict XML escaping on title
    assert.ok(texts[0].includes("告警"));
    assert.ok(texts[0].includes("&amp;"));
    assert.ok(texts[0].includes("&lt;script&gt;"));
    assert.ok(texts[0].includes("&quot;quote&quot;"));
    assert.ok(texts[0].includes("&apos;single&apos;"));
    assert.ok(texts[0].includes("$(calc.exe)"));
    assert.ok(texts[0].includes("$env:PATH"));
    assert.equal(texts[0].includes("'"), false);
    assert.equal(texts[0].includes('"'), false);

    // Verify intact CJK + Hangul + emoji + escaped XML on body, with PowerShell tokens transported solely inside Base64
    assert.ok(texts[1].includes("中文测试 · 日本語テスト · 한국어 · 🚀"));
    assert.ok(texts[1].includes("`n &apos;; Remove-Item -Recurse C:\\; &apos;"));
    assert.ok(texts[1].includes("&lt;tag&gt;&amp;&quot;&apos;"));
    assert.equal(texts[1].includes("second line ignored"), false);
    assert.equal(script.includes("Remove-Item"), false);
    assert.equal(script.includes("calc.exe"), false);

    // Verify invalid XML 1.0 control chars and lone surrogates were stripped
    for (const ch of ["\u0000", "\u0007", "\u001b", "\u0081", "\uFFFE", "\uD800"]) {
      assert.equal(xml.includes(ch), false, `unexpected invalid char U+${ch.charCodeAt(0).toString(16)}`);
    }

    // Also verify localized zh-CN Session and remote login alerts survive UTF-16LE Base64 cleanly
    const rLocalizedSession = await notifier.notify({
      title: "Claude Code needs input",
      body: "需要确认部署脚本",
      action: { name: "pane.focus", args: { pane: "p-win-1" } },
    });
    assert.equal(rLocalizedSession.ok, true);
    const locXml = extractDecodedToastXml(decodeEncodedCommand(fake.execCalls[1].args[5]));
    const locTexts = [...locXml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]);
    assert.equal(locTexts.length, 3);
    assert.match(locTexts[0], /待处理 · my-app/);
    assert.match(locTexts[2], /需要确认部署脚本/);

    const rLogin = await notifier.notify({
      title: "Remote",
      body: "devbox needs login; run hc machine login devbox",
      level: "warning",
    });
    assert.equal(rLogin.ok, true);
    const loginScript = decodeEncodedCommand(fake.execCalls[2].args[5]);
    const loginXml = extractDecodedToastXml(loginScript);
    const loginTexts = [...loginXml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]);
    assert.equal(loginTexts.length, 2);
    assert.match(loginTexts[0], /devbox/);
    assert.equal(loginTexts[1], "hc machine login devbox");
    assert.match(loginScript, /^\$toast\.Group = 'arbor-login'$/m);
  });

  it("transports WinRT XML via UTF-16LE Base64 so Unicode single quotes (\\u2018-\\u201b) cannot break or inject into PowerShell 5.1", async () => {
    const fake = createWindowsFakeHost();
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    // 1. Typographic apostrophes / quotes in normal agent output
    const rTypo = await notifier.notify({
      title: "I\u2019m blocked on \u2018deploy\u2019",
      body: "Check \u201aquote\u201b and don\u2019t proceed yet",
      level: "warning",
    });
    assert.equal(rTypo.ok, true);

    // 2. Hostile PowerShell 5.1 Unicode single-quote breakout injection attempt
    const rInject = await notifier.notify({
      title: "Alert \u2019 ; calc.exe ; \u2018",
      body: "Payload \u201a ; Start-Process notepad.exe ; \u201b",
      level: "error",
    });
    assert.equal(rInject.ok, true);

    assert.equal(fake.execCalls.length, 2);

    const typoScript = decodeEncodedCommand(fake.execCalls[0].args[5]);
    const injectScript = decodeEncodedCommand(fake.execCalls[1].args[5]);

    for (const [label, script] of [
      ["typographic", typoScript],
      ["injection", injectScript],
    ]) {
      // Zero Unicode single quotes or non-ASCII user text anywhere in the PowerShell script itself
      assert.equal(
        /[\u2018\u2019\u201a\u201b]/.test(script),
        false,
        `${label}: PowerShell script must never contain raw Unicode single quotes`,
      );
      assert.equal(
        /[^\x09\x0a\x0d\x20-\x7e]/.test(script),
        false,
        `${label}: PowerShell script must stay strictly ASCII outside Base64`,
      );
      assert.match(script, /^\$toast\.Tag = '[0-9a-f]{16}'$/m);
      assert.match(script, /^\$toast\.Group = 'arbor(?:-[a-z0-9]{1,10})?'$/m);
    }

    // Zero raw untrusted text outside Base64
    for (const forbidden of ["blocked", "deploy", "quote", "proceed"]) {
      assert.equal(typoScript.includes(forbidden), false);
    }
    for (const forbidden of ["calc.exe", "Start-Process", "notepad.exe", "Payload"]) {
      assert.equal(injectScript.includes(forbidden), false);
    }

    // Decoded XML payloads preserve typographic quotes and safely contain hostile text inside <text>
    const typoXml = extractDecodedToastXml(typoScript);
    const typoTexts = [...typoXml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]);
    assert.deepEqual(typoTexts, [
      "I\u2019m blocked on \u2018deploy\u2019",
      "Check \u201aquote\u201b and don\u2019t proceed yet",
    ]);

    const injectXml = extractDecodedToastXml(injectScript);
    const injectTexts = [...injectXml.matchAll(/<text>([^<]*)<\/text>/g)].map((m) => m[1]);
    assert.deepEqual(injectTexts, [
      "Alert \u2019 ; calc.exe ; \u2018",
      "Payload \u201a ; Start-Process notepad.exe ; \u201b",
    ]);
  });

  it("derives deterministic <=16-char ASCII Tag and Group from dedupKey for Action Center in-place replacement", async () => {
    const fake = createWindowsFakeHost();
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    // Same target updated with new content -> identical Tag & Group
    await notifier.notify({
      title: "Claude Code needs input",
      body: "Step 1 approval?",
      action: { name: "pane.focus", args: { pane: "p-win-1" } },
    });
    await notifier.notify({
      title: "Claude Code needs input",
      body: "Step 2 approval?",
      action: { name: "pane.focus", args: { pane: "p-win-1" } },
    });

    // Two distinct targets sharing a >16-char prefix -> distinct <=16-char Tags
    await notifier.notify({
      title: "very-long-shared-workspace-prefix-exceeding-16-chars-alpha",
      body: "First alert",
      level: "warning",
    });
    await notifier.notify({
      title: "very-long-shared-workspace-prefix-exceeding-16-chars-beta",
      body: "Second alert",
      level: "warning",
    });

    // Advance past burst window so we can test pure non-ASCII dedup keys too
    fake.advance(6_000);
    await notifier.notify({
      title: "磁盘空间不足告警",
      body: "C 盘剩余空间低于 1GB",
      level: "error",
    });
    await notifier.notify({
      title: "远程主机连接中断",
      body: "devbox 不可达",
      level: "error",
    });

    assert.equal(fake.execCalls.length, 6);

    const parsed = fake.execCalls.map((call) => {
      const script = decodeEncodedCommand(call.args[5]);
      const tagMatch = script.match(/^\$toast\.Tag = '([^']+)'$/m);
      const groupMatch = script.match(/^\$toast\.Group = '([^']+)'$/m);
      assert.ok(tagMatch, "expected $toast.Tag assignment");
      assert.ok(groupMatch, "expected $toast.Group assignment");
      const tag = tagMatch[1];
      const group = groupMatch[1];
      assert.match(tag, /^[a-zA-Z0-9_-]{1,16}$/, `Tag must be <=16 ASCII chars, got: ${tag}`);
      assert.match(group, /^[a-zA-Z0-9_-]{1,16}$/, `Group must be <=16 ASCII chars, got: ${group}`);
      return { tag, group };
    });

    // Same Session dedupKey -> identical Tag and Group
    assert.equal(parsed[0].tag, parsed[1].tag);
    assert.equal(parsed[0].group, parsed[1].group);

    // Long shared prefix -> distinct Tags
    assert.notEqual(parsed[2].tag, parsed[3].tag);
    assert.equal(parsed[2].group, parsed[3].group);

    // Distinct CJK titles -> distinct ASCII Tags
    assert.notEqual(parsed[4].tag, parsed[5].tag);
  });

  it("supports sendTest() on Windows (bypassing focus/setting/cooldown) and reports structured success and failure reasons", async () => {
    // 1. Success even when window is focused & systemNotifications is disabled
    const okFake = createWindowsFakeHost({
      window: {
        platform: "windows",
        titlebar: "system",
        buttons: true,
        maximized: false,
        fullscreen: false,
        active: true,
        visible: true,
      },
      shared: { "herdr-works.arbor.settings": { systemNotifications: false } },
      settings: { wsl: "Ubuntu" },
    });
    const okNotifier = createSystemNotifier(okFake.host, { now: okFake.now });

    const r1 = await okNotifier.sendTest({
      title: "Arbor",
      subtitle: "System Notifications",
      body: "Native unfocused notifications are working on this computer.",
    });
    assert.deepEqual(r1, {
      ok: true,
      state: "sent",
      backend: "powershell-winrt",
      reason: null,
    });
    assert.equal(okFake.execCalls.length, 1);
    assert.equal(okFake.execCalls[0].command, "powershell.exe");
    assert.deepEqual(okFake.execCalls[0].options, { timeout: 8_000 });
    const testScript = decodeEncodedCommand(okFake.execCalls[0].args[5]);
    const testXml = extractDecodedToastXml(testScript);
    assert.equal(testScript.includes("Native unfocused notifications"), false);
    assert.ok(testXml.includes("<text>Arbor</text><text>System Notifications</text><text>Native unfocused notifications are working on this computer.</text>"));

    // Second immediate sendTest() bypasses cooldown
    const r2 = await okNotifier.sendTest({
      title: "Arbor",
      subtitle: "System Notifications",
      body: "Native unfocused notifications are working on this computer.",
    });
    assert.equal(r2.ok, true);
    assert.equal(okFake.execCalls.length, 2);

    // 2. Non-zero exit with stderr
    const failStderrFake = createWindowsFakeHost({
      exec: async () => ({
        code: 1,
        stdout: "",
        stderr: "AuthorizationManager check failed: execution policy",
      }),
    });
    const rFailStderr = await createSystemNotifier(failStderrFake.host).sendTest();
    assert.deepEqual(rFailStderr, {
      ok: false,
      state: "failed",
      backend: "powershell-winrt",
      reason: "AuthorizationManager check failed: execution policy",
    });

    // 3. Non-zero exit with empty stderr
    const failCodeFake = createWindowsFakeHost({
      exec: async () => ({ code: 127, stdout: "", stderr: "" }),
    });
    const rFailCode = await createSystemNotifier(failCodeFake.host).sendTest();
    assert.deepEqual(rFailCode, {
      ok: false,
      state: "failed",
      backend: "powershell-winrt",
      reason: "exit 127",
    });

    // 4. Spawn failure (e.g. missing WSL interop / powershell.exe ENOENT)
    const spawnErrFake = createWindowsFakeHost({
      exec: async () => {
        throw new Error("spawn powershell.exe ENOENT");
      },
    });
    const rSpawnErr = await createSystemNotifier(spawnErrFake.host).sendTest();
    assert.deepEqual(rSpawnErr, {
      ok: false,
      state: "failed",
      backend: "powershell-winrt",
      reason: "spawn powershell.exe ENOENT",
    });

    // 5. Missing exec capability on host
    const noExecFake = createWindowsFakeHost({ omitExec: true });
    const rNoExec = await createSystemNotifier(noExecFake.host).sendTest();
    assert.deepEqual(rNoExec, {
      ok: false,
      state: "failed",
      backend: "powershell-winrt",
      reason: "exec-unavailable",
    });
  });

  it("fails silently on background errors, enforces cooldown/concurrency, and suppresses settled callbacks after close()", async () => {
    // 1. Background spawn error & non-zero exit never throw and never call herdr.notify()
    let callCount = 0;
    const failFake = createWindowsFakeHost({
      exec: async () => {
        callCount += 1;
        if (callCount === 1) {
          return { code: 1, stdout: "", stderr: "WinRT notification service unavailable" };
        }
        throw new Error("timed out after 8000ms");
      },
    });
    const failNotifier = createSystemNotifier(failFake.host, { now: failFake.now });

    const bg1 = await failNotifier.notify({
      title: "Build failed",
      body: "Cargo check exited 1",
      level: "error",
    });
    assert.equal(bg1.ok, false);
    assert.equal(bg1.state, "failed");
    assert.equal(bg1.backend, "powershell-winrt");

    const bg2 = await failNotifier.notify({
      title: "Network warning",
      body: "SSH tunnel dropped",
      level: "warning",
    });
    assert.equal(bg2.ok, false);
    assert.equal(bg2.state, "failed");
    assert.equal(failFake.notifyCalls.length, 0);

    // 2. Active window skips delivery completely
    failFake.setWindow({
      platform: "windows",
      titlebar: "system",
      buttons: true,
      maximized: false,
      fullscreen: false,
      active: true,
      visible: true,
    });
    const skippedActive = await failNotifier.notify({
      title: "Another error",
      body: "Should be skipped while focused",
      level: "error",
    });
    assert.equal(skippedActive.state, "skipped");
    assert.equal(skippedActive.reason, "window-active");
    assert.equal(failFake.execCalls.length, 2);

    // 3. In-flight close() returns skipped and discards queued work cleanly
    const deferreds = [];
    const slowFake = createWindowsFakeHost({
      exec: () =>
        new Promise((resolve) => {
          deferreds.push(resolve);
        }),
    });
    const slowNotifier = createSystemNotifier(slowFake.host, { now: slowFake.now });

    const p1 = slowNotifier.notify({ title: "Err 1", body: "a", level: "error" });
    const p2 = slowNotifier.notify({ title: "Err 2", body: "b", level: "error" });
    const p3 = slowNotifier.notify({ title: "Err 3", body: "c", level: "error" });

    assert.equal(slowFake.execCalls.length, 2, "max 2 concurrent powershell.exe processes");
    slowNotifier.close();

    // Queued third resolves immediately as closed
    const r3 = await p3;
    assert.equal(r3.state, "skipped");
    assert.equal(r3.reason, "closed");

    // Settling in-flight execs after close() resolves cleanly as closed
    deferreds[0]({ code: 0, stdout: "", stderr: "" });
    deferreds[1]({ code: 1, stdout: "", stderr: "late error" });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.state, "skipped");
    assert.equal(r1.reason, "closed");
    assert.equal(r2.state, "skipped");
    assert.equal(r2.reason, "closed");
    assert.equal(slowFake.notifyCalls.length, 0);
  });
});
