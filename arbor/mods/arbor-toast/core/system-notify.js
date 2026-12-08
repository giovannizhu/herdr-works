// Pure GPUI-free System Notification dispatcher for `arbor-toast` (ADR 0015).
// Zero gpui-kit / gpui-base / herdr / Node-only globals; all host I/O arrives via port.

import { SETTINGS_SHARED_KEY } from "./i18n.js";
import { buildHostSnapshot, resolveToastViewModel } from "./toast-model.js";
import { ALLOWED_SESSION_FOCUS_ACTIONS, deriveToastDedupKey } from "./toast-queue.js";
import { cleanTailSingleLine, readTerminalRowsTail } from "./toast-snippets.js";

export const SYSTEM_NOTIFY_SYMBOL = Symbol.for("herdr-works.arbor.systemNotifications");
export const SYSTEM_NOTIFY_TEST_STATUS_KEY = "herdr-works.arbor.systemNotifyTestStatus";

export const SYSTEM_NOTIFY_BODY_MAX_CHARS = 160;
export const SYSTEM_NOTIFY_COOLDOWN_MS = 5_000;
export const SYSTEM_NOTIFY_BURST_WINDOW_MS = 5_000;
export const SYSTEM_NOTIFY_MAX_BURST = 4;
export const SYSTEM_NOTIFY_MAX_CONCURRENT = 2;
export const MACOS_EXEC_TIMEOUT_MS = 4_000;
export const WINDOWS_EXEC_TIMEOUT_MS = 8_000;

const WINDOWS_POWERSHELL_FALLBACK_AUMID =
  "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";
const SYNTHETIC_KINDS = Object.freeze(new Set(["preview", "collapse-peek", "suppressed"]));
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_GLOBAL_RE = /[\u0000-\u001f\u007f]/g;

function isSystemNotificationsEnabled(host) {
  const settings = host?.shared?.(SETTINGS_SHARED_KEY);
  if (settings && typeof settings === "object" && typeof settings.systemNotifications === "boolean") {
    return settings.systemNotifications;
  }
  return true;
}

function sanitizeText(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(CONTROL_CHARS_GLOBAL_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

function firstNonEmptyLine(raw) {
  if (typeof raw !== "string") return "";
  for (const line of raw.split(/\r?\n/)) {
    const cleaned = sanitizeText(line);
    if (cleaned) return cleaned;
  }
  return "";
}

function clampBodyText(raw, maxChars = SYSTEM_NOTIFY_BODY_MAX_CHARS) {
  const cleaned = sanitizeText(raw);
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function sanitizeGroupId(raw) {
  const clean = sanitizeText(raw);
  return clean ? clean.slice(0, 128) : "arbor";
}

function safeTerminalNotifierArg(raw) {
  const clean = sanitizeText(raw);
  if (!clean) return "Arbor";
  return clean.startsWith("-") ? `\\${clean}` : clean;
}

function shellQuotePosix(raw) {
  return `'${String(raw).replace(/'/g, "'\\''")}'`;
}

function isValidTargetId(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !CONTROL_CHARS_RE.test(value)
  );
}

function sanitizeAllowlistedFocusAction(action) {
  if (!action || typeof action !== "object") return null;
  const name = typeof action.name === "string" ? action.name : "";
  if (!ALLOWED_SESSION_FOCUS_ACTIONS.has(name)) return null;
  const args = action.args && typeof action.args === "object" ? action.args : null;
  if (!args) return null;

  if (name === "pane.focus") {
    if (isValidTargetId(args.pane)) return { name, args: { pane: args.pane } };
    if (isValidTargetId(args.terminal)) return { name, args: { terminal: args.terminal } };
    return null;
  }
  if (name === "agent.focus") {
    if (isValidTargetId(args.terminal)) return { name, args: { terminal: args.terminal } };
    if (isValidTargetId(args.pane)) return { name, args: { pane: args.pane } };
    return null;
  }
  if (name === "tab.select" || name === "space.select") {
    if (isValidTargetId(args.id)) return { name, args: { id: args.id } };
    if (Number.isInteger(args.index) && args.index >= 1) {
      return { name, args: { index: args.index } };
    }
    return null;
  }
  return null;
}

function buildMacosExecuteCommand(focusAction) {
  const safe = sanitizeAllowlistedFocusAction(focusAction);
  if (!safe) return null;
  return `open -a Herdr && herdr-app do ${shellQuotePosix(safe.name)} ${shellQuotePosix(JSON.stringify(safe.args))}`;
}

function escapeAppleScriptString(raw) {
  return sanitizeText(raw)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

function formatExecError(res, err = null) {
  if (err) {
    const msg =
      typeof err?.message === "string" ? sanitizeText(err.message) : sanitizeText(String(err));
    return msg || "exec-error";
  }
  const stderr = typeof res?.stderr === "string" ? sanitizeText(res.stderr) : "";
  if (stderr) return stderr.slice(0, 120);
  if (Number.isFinite(res?.code)) return `exit ${res.code}`;
  return "exec-failed";
}

// Turns a System-Notification-worthy toast view model into the delivery payload.
function projectNotificationPayload(vm0, toastProps, host, snapshot, { bodyMaxChars }) {
  let vm = vm0;

  // Synchronous in-memory terminalRows enrichment for blocked Sessions even when visible === false.
  // Never waits on remote SSH (`hc read`); unattached terminals return null immediately.
  if (
    vm.kind === "session" &&
    vm.status === "blocked" &&
    vm.needsTailRead &&
    vm.terminal &&
    vm.tailKey &&
    !host?.checking?.() &&
    typeof host?.terminalRows === "function"
  ) {
    const rawTail = readTerminalRowsTail(host, vm.terminal, 6);
    const cleanedTail = rawTail ? cleanTailSingleLine(rawTail) : null;
    if (cleanedTail) {
      vm = resolveToastViewModel(
        toastProps,
        { ...snapshot, tailTextByKey: new Map([[vm.tailKey, cleanedTail]]) },
        snapshot.locale,
      );
    }
  }

  if (vm.kind === "session") {
    const title =
      sanitizeText(vm.workspaceName ? `${vm.chipLabel} · ${vm.workspaceName}` : vm.chipLabel) ||
      "Arbor";
    const subtitle = sanitizeText(
      [vm.sessionTitle, vm.branch, vm.machine].filter(Boolean).join(" · "),
    );
    const body = clampBodyText(vm.detailText || "", bodyMaxChars);
    const dedupKey =
      deriveToastDedupKey(toastProps) ||
      `session:${vm.terminal || vm.paneId || vm.sessionTitle || title}`;
    return {
      kind: "session",
      status: vm.status,
      title,
      subtitle,
      body,
      dedupKey,
      group: sanitizeGroupId(`arbor:${dedupKey}`),
      focusAction: sanitizeAllowlistedFocusAction(vm.primaryAction?.action),
      priority: vm.status === "blocked" ? 3 : 1,
    };
  }

  if (vm.kind === "login") {
    const title = sanitizeText(vm.title) || "Arbor";
    const body = clampBodyText(vm.command, bodyMaxChars);
    const dedupKey = `login:${vm.machine}`;
    return {
      kind: "login",
      status: "login",
      title,
      subtitle: "",
      body,
      dedupKey,
      group: sanitizeGroupId(`arbor:${dedupKey}`),
      focusAction: null,
      priority: 2,
    };
  }

  if (vm.kind === "generic") {
    const title = sanitizeText(vm.singleLineTitle) || firstNonEmptyLine(vm.title) || "Arbor";
    const body = clampBodyText(
      sanitizeText(vm.singleLineBody) || firstNonEmptyLine(vm.body),
      bodyMaxChars,
    );
    const dedupKey = `generic:${toastProps.level}:${title}`;
    return {
      kind: "generic",
      status: toastProps.level,
      title,
      subtitle: "",
      body,
      dedupKey,
      group: sanitizeGroupId(`arbor:${dedupKey}`),
      focusAction: null,
      priority: toastProps.level === "error" ? 3 : 2,
    };
  }

  return null;
}

function buildContentFingerprint(payload) {
  return JSON.stringify([
    payload.kind,
    payload.status,
    payload.title,
    payload.subtitle,
    payload.body,
  ]);
}

function stripInvalidXmlChars(raw) {
  const str = String(raw ?? "");
  let out = "";
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        const low = str.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          out += str[i] + str[i + 1];
          i += 1;
        }
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      continue;
    }
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      (code >= 0x7f && code <= 0x84) ||
      (code >= 0x86 && code <= 0x9f) ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      continue;
    }
    out += str[i];
  }
  return out;
}

function escapeXmlText(raw) {
  return stripInvalidXmlChars(sanitizeText(raw))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function encodeUtf16LeBase64(text) {
  const str = String(text ?? "");
  const bytes = new Uint8Array(str.length * 2);
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = (code >>> 8) & 0xff;
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >>> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >>> 12) & 0x3f];
    out += has1 ? BASE64_ALPHABET[(triple >>> 6) & 0x3f] : "=";
    out += has2 ? BASE64_ALPHABET[triple & 0x3f] : "=";
  }
  return out;
}

function fnv1a32(str, seed) {
  let hash = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function deriveWindowsToastTagAndGroup(dedupKey) {
  const key = sanitizeText(dedupKey) || "arbor";
  const colonIdx = key.indexOf(":");
  const rawCategory = colonIdx > 0 ? key.slice(0, colonIdx) : "";
  const cleanCategory = rawCategory
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 10);
  const group = cleanCategory ? `arbor-${cleanCategory}` : "arbor";
  const h1 = fnv1a32(key, 0x811c9dc5);
  const h2 = fnv1a32(`\u0000${key}`, 0x9e3779b1);
  const tag = `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
  return { tag, group };
}

function buildWindowsToastXml(payload) {
  const title = escapeXmlText(payload?.title || "Arbor") || "Arbor";
  const subtitle = escapeXmlText(payload?.subtitle || "");
  const body = escapeXmlText(payload?.body || "");
  const textNodes = [`<text>${title}</text>`];
  if (subtitle) textNodes.push(`<text>${subtitle}</text>`);
  if (body) textNodes.push(`<text>${body}</text>`);
  return (
    `<toast><visual><binding template="ToastGeneric">${textNodes.join("")}` +
    `</binding></visual><audio silent="true"/></toast>`
  );
}

function buildWindowsToastPowerShellScript(payload) {
  const xml = buildWindowsToastXml(payload);
  // Transport WinRT XML via UTF-16LE Base64 so zero untrusted user/agent characters
  // (including PowerShell 5.1 Unicode single-quote delimiters U+2018..U+201B) ever appear
  // inside a PowerShell string literal. Tag, Group, and fallback AUMID are strictly ASCII.
  const xmlBase64 = encodeUtf16LeBase64(xml);
  const { tag, group } = deriveWindowsToastTagAndGroup(payload?.dedupKey || payload?.group);
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
    "[Windows.UI.Notifications.ToastNotification, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null",
    "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null",
    `$fallbackAppId = '${WINDOWS_POWERSHELL_FALLBACK_AUMID}'`,
    "$appId = $null",
    "try { $appId = (Get-StartApps | Where-Object { $_.Name -like '*Herdr*' } | Select-Object -First 1 -ExpandProperty AppID) } catch {}",
    "if ([string]::IsNullOrWhiteSpace($appId)) {",
    "  try { $appId = (Get-ItemProperty -Path 'HKCU:\\SOFTWARE\\Classes\\AppUserModelId\\*','HKLM:\\SOFTWARE\\Classes\\AppUserModelId\\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like '*Herdr*' -or $_.PSChildName -like '*Herdr*' } | Select-Object -First 1 -ExpandProperty PSChildName) } catch {}",
    "}",
    "if ([string]::IsNullOrWhiteSpace($appId)) { $appId = $fallbackAppId }",
    `$xmlText = [System.Text.Encoding]::Unicode.GetString([System.Convert]::FromBase64String('${xmlBase64}'))`,
    "$xml = New-Object Windows.Data.Xml.Dom.XmlDocument",
    "$xml.LoadXml($xmlText)",
    "$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)",
    `$toast.Tag = '${tag}'`,
    `$toast.Group = '${group}'`,
    "try {",
    "  [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($appId).Show($toast)",
    "} catch {",
    "  if ($appId -ne $fallbackAppId) {",
    "    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($fallbackAppId).Show($toast)",
    "  } else {",
    "    throw",
    "  }",
    "}",
  ].join("\n");
}

async function deliverWindowsWinRt(payload, context) {
  const host = context?.host;
  const timeoutMs = Number.isFinite(context?.timeoutMs)
    ? context.timeoutMs
    : WINDOWS_EXEC_TIMEOUT_MS;
  const isClosed = typeof context?.isClosed === "function" ? context.isClosed : () => false;

  if (isClosed()) {
    return { ok: false, state: "skipped", backend: "powershell-winrt", reason: "closed" };
  }
  if (typeof host?.exec !== "function") {
    return {
      ok: false,
      state: "failed",
      backend: "powershell-winrt",
      reason: "exec-unavailable",
    };
  }

  const script = buildWindowsToastPowerShellScript(payload);
  const encoded = encodeUtf16LeBase64(script);
  const args = [
    "-NoProfile",
    "-NonInteractive",
    "-WindowStyle",
    "Hidden",
    "-EncodedCommand",
    encoded,
  ];

  try {
    const res = await host.exec("powershell.exe", args, {
      timeout: timeoutMs,
    });
    if (isClosed()) {
      return { ok: false, state: "skipped", backend: "powershell-winrt", reason: "closed" };
    }
    if (res?.code === 0) {
      return { ok: true, state: "sent", backend: "powershell-winrt", reason: null };
    }
    return {
      ok: false,
      state: "failed",
      backend: "powershell-winrt",
      reason: formatExecError(res),
    };
  } catch (err) {
    if (isClosed()) {
      return { ok: false, state: "skipped", backend: "powershell-winrt", reason: "closed" };
    }
    return {
      ok: false,
      state: "failed",
      backend: "powershell-winrt",
      reason: formatExecError(null, err),
    };
  }
}

export function createSystemNotifier(host = {}, options = {}) {
  const clock = typeof options.now === "function" ? options.now : () => Date.now();
  const cooldownMs =
    Number.isFinite(options.cooldownMs) && options.cooldownMs >= 0
      ? options.cooldownMs
      : SYSTEM_NOTIFY_COOLDOWN_MS;
  const burstWindowMs =
    Number.isFinite(options.burstWindowMs) && options.burstWindowMs > 0
      ? options.burstWindowMs
      : SYSTEM_NOTIFY_BURST_WINDOW_MS;
  const maxBurst =
    Number.isFinite(options.maxBurst) && options.maxBurst > 0
      ? Math.floor(options.maxBurst)
      : SYSTEM_NOTIFY_MAX_BURST;
  const maxConcurrent =
    Number.isFinite(options.maxConcurrent) && options.maxConcurrent > 0
      ? Math.floor(options.maxConcurrent)
      : SYSTEM_NOTIFY_MAX_CONCURRENT;
  const macosTimeoutMs = Number.isFinite(options.macosTimeoutMs)
    ? options.macosTimeoutMs
    : MACOS_EXEC_TIMEOUT_MS;
  const windowsTimeoutMs = Number.isFinite(options.windowsTimeoutMs)
    ? options.windowsTimeoutMs
    : WINDOWS_EXEC_TIMEOUT_MS;
  const bodyMaxChars =
    Number.isFinite(options.bodyMaxChars) && options.bodyMaxChars > 0
      ? Math.floor(options.bodyMaxChars)
      : SYSTEM_NOTIFY_BODY_MAX_CHARS;
  const deliverWindowsFn =
    typeof options.windowsAdapter === "function"
      ? options.windowsAdapter
      : deliverWindowsWinRt;

  let closed = false;
  let terminalNotifierAvailable = null; // null = unprobed, boolean = cached
  let terminalNotifierProbePromise = null;
  let inFlight = 0;
  let nextQueueSeq = 0;
  const cooldownMap = new Map(); // dedupKey -> { fingerprint, at }
  const recentDispatches = []; // timestamps of started dispatches within burstWindowMs
  const pendingQueue = []; // { platform, payload, fingerprint, enqueuedAt, seq, resolve }

  function pruneCooldown(nowMs) {
    for (const [key, entry] of cooldownMap.entries()) {
      if (nowMs - entry.at >= cooldownMs) {
        cooldownMap.delete(key);
      }
    }
  }

  function pruneBurstWindow(nowMs) {
    while (recentDispatches.length > 0 && nowMs - recentDispatches[0] >= burstWindowMs) {
      recentDispatches.shift();
    }
  }

  function clearMatchingCooldown(dedupKey, fingerprint, at) {
    const cur = cooldownMap.get(dedupKey);
    if (cur && cur.fingerprint === fingerprint && cur.at === at) {
      cooldownMap.delete(dedupKey);
    }
  }

  function evictLowestPriorityQueued(incomingPriority) {
    let victimIdx = -1;
    for (let i = 0; i < pendingQueue.length; i += 1) {
      const item = pendingQueue[i];
      if (item.payload.priority >= incomingPriority) continue;
      if (
        victimIdx === -1 ||
        item.payload.priority < pendingQueue[victimIdx].payload.priority ||
        (item.payload.priority === pendingQueue[victimIdx].payload.priority &&
          item.seq < pendingQueue[victimIdx].seq)
      ) {
        victimIdx = i;
      }
    }
    if (victimIdx === -1) return false;
    const [victim] = pendingQueue.splice(victimIdx, 1);
    clearMatchingCooldown(victim.payload.dedupKey, victim.fingerprint, victim.enqueuedAt);
    victim.resolve({
      ok: false,
      state: "skipped",
      backend: null,
      reason: "burst-overflow",
    });
    return true;
  }

  function pickNextQueuedIndex() {
    let bestIdx = 0;
    for (let i = 1; i < pendingQueue.length; i += 1) {
      const cur = pendingQueue[i];
      const best = pendingQueue[bestIdx];
      if (
        cur.payload.priority > best.payload.priority ||
        (cur.payload.priority === best.payload.priority && cur.seq < best.seq)
      ) {
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  async function ensureTerminalNotifierProbe() {
    if (terminalNotifierAvailable !== null) {
      return terminalNotifierAvailable;
    }
    if (terminalNotifierProbePromise) {
      return terminalNotifierProbePromise;
    }
    terminalNotifierProbePromise = (async () => {
      try {
        const res = await host.exec("which", ["terminal-notifier"], {
          timeout: macosTimeoutMs,
        });
        if (closed) return false;
        const found =
          res?.code === 0 &&
          typeof res.stdout === "string" &&
          res.stdout.trim().length > 0;
        terminalNotifierAvailable = found;
        return found;
      } catch {
        if (!closed) terminalNotifierAvailable = false;
        return false;
      } finally {
        terminalNotifierProbePromise = null;
      }
    })();
    return terminalNotifierProbePromise;
  }

  async function deliverMacosOsascript(payload) {
    const title = payload.title || "Arbor";
    const body = payload.body || title;
    const subtitlePart = payload.subtitle
      ? ` subtitle "${escapeAppleScriptString(payload.subtitle)}"`
      : "";
    const script =
      `display notification "${escapeAppleScriptString(body)}" ` +
      `with title "${escapeAppleScriptString(title)}"${subtitlePart}`;
    try {
      const res = await host.exec("osascript", ["-e", script], {
        timeout: macosTimeoutMs,
      });
      if (closed) {
        return { ok: false, state: "skipped", backend: "osascript", reason: "closed" };
      }
      if (res?.code === 0) {
        return { ok: true, state: "sent", backend: "osascript", reason: null };
      }
      return {
        ok: false,
        state: "failed",
        backend: "osascript",
        reason: formatExecError(res),
      };
    } catch (err) {
      if (closed) {
        return { ok: false, state: "skipped", backend: "osascript", reason: "closed" };
      }
      return {
        ok: false,
        state: "failed",
        backend: "osascript",
        reason: formatExecError(null, err),
      };
    }
  }

  async function deliverMacos(payload) {
    const hasTerminalNotifier = await ensureTerminalNotifierProbe();
    if (closed) {
      return { ok: false, state: "skipped", backend: null, reason: "closed" };
    }

    if (hasTerminalNotifier) {
      const args = [
        "-title",
        safeTerminalNotifierArg(payload.title || "Arbor"),
        "-message",
        safeTerminalNotifierArg(payload.body || payload.title || "Arbor"),
        "-group",
        safeTerminalNotifierArg(payload.group || "arbor"),
      ];
      if (payload.subtitle) {
        args.push("-subtitle", safeTerminalNotifierArg(payload.subtitle));
      }
      const executeCmd = buildMacosExecuteCommand(payload.focusAction);
      if (executeCmd) {
        args.push("-execute", executeCmd);
      }

      try {
        const res = await host.exec("terminal-notifier", args, {
          timeout: macosTimeoutMs,
        });
        if (closed) {
          return {
            ok: false,
            state: "skipped",
            backend: "terminal-notifier",
            reason: "closed",
          };
        }
        if (res?.code === 0) {
          return { ok: true, state: "sent", backend: "terminal-notifier", reason: null };
        }
        // Non-zero exit -> fall back silently to built-in osascript
      } catch {
        if (closed) {
          return {
            ok: false,
            state: "skipped",
            backend: "terminal-notifier",
            reason: "closed",
          };
        }
        // Binary failed to spawn -> invalidate cache and fall back silently to osascript
        terminalNotifierAvailable = false;
      }
    }

    if (closed) {
      return { ok: false, state: "skipped", backend: null, reason: "closed" };
    }
    return deliverMacosOsascript(payload);
  }

  async function deliverPlatform(platform, payload) {
    if (platform === "linux") {
      return {
        ok: false,
        state: "unsupported",
        backend: "none",
        reason: "unsupported-platform",
      };
    }
    if (platform === "windows") {
      return deliverWindowsFn(payload, {
        host,
        timeoutMs: windowsTimeoutMs,
        isClosed: () => closed,
      });
    }
    if (platform !== "macos") {
      return {
        ok: false,
        state: "unsupported",
        backend: "none",
        reason: "unsupported-platform",
      };
    }
    if (typeof host?.exec !== "function") {
      return { ok: false, state: "failed", backend: null, reason: "exec-unavailable" };
    }
    return deliverMacos(payload);
  }

  function drainQueue() {
    while (!closed && inFlight < maxConcurrent && pendingQueue.length > 0) {
      const idx = pickNextQueuedIndex();
      const [item] = pendingQueue.splice(idx, 1);
      const startNow = clock();
      pruneBurstWindow(startNow);
      recentDispatches.push(startNow);
      runDelivery(item.platform, item.payload).then(item.resolve);
    }
  }

  async function runDelivery(platform, payload) {
    inFlight += 1;
    try {
      const result = await deliverPlatform(platform, payload);
      if (closed) {
        return { ok: false, state: "skipped", backend: result?.backend ?? null, reason: "closed" };
      }
      return result;
    } catch (err) {
      if (closed) {
        return { ok: false, state: "skipped", backend: null, reason: "closed" };
      }
      return {
        ok: false,
        state: "failed",
        backend: null,
        reason: formatExecError(null, err),
      };
    } finally {
      inFlight = Math.max(0, inFlight - 1);
      if (!closed) {
        drainQueue();
      }
    }
  }

  async function notify(toastProps) {
    if (closed) {
      return { ok: false, state: "skipped", backend: null, reason: "closed" };
    }
    if (host?.checking?.()) {
      return { ok: false, state: "skipped", backend: null, reason: "checking" };
    }
    const win = typeof host?.window === "function" ? host.window() : null;
    if (!win) {
      return { ok: false, state: "skipped", backend: null, reason: "no-window" };
    }
    if (!isSystemNotificationsEnabled(host)) {
      return { ok: false, state: "skipped", backend: null, reason: "disabled" };
    }

    // Whether this event deserves a System Notification is the Notification Target's call
    // (toast model, ADR 0015); this module only delivers.
    const nowMs = clock();
    const props = toastProps && typeof toastProps === "object" ? toastProps : {};
    const snapshot = buildHostSnapshot(host, { now: nowMs });
    const vm = resolveToastViewModel(props, snapshot, snapshot.locale);
    if (!vm.worthiness.system) {
      const reason = snapshot.windowActive
        ? "window-active"
        : SYNTHETIC_KINDS.has(vm.notificationKind)
          ? "synthetic"
          : "filtered";
      return { ok: false, state: "skipped", backend: null, reason };
    }
    const payload = projectNotificationPayload(vm, props, host, snapshot, { bodyMaxChars });

    if (win.platform === "linux" || (win.platform !== "macos" && win.platform !== "windows")) {
      return {
        ok: false,
        state: "unsupported",
        backend: "none",
        reason: "unsupported-platform",
      };
    }

    pruneCooldown(nowMs);
    const fingerprint = buildContentFingerprint(payload);
    const prevCooldown = cooldownMap.get(payload.dedupKey);
    if (
      prevCooldown &&
      prevCooldown.fingerprint === fingerprint &&
      nowMs - prevCooldown.at < cooldownMs
    ) {
      return { ok: false, state: "skipped", backend: null, reason: "cooldown" };
    }

    pruneBurstWindow(nowMs);
    if (recentDispatches.length + pendingQueue.length >= maxBurst) {
      const evicted = evictLowestPriorityQueued(payload.priority);
      if (!evicted) {
        return { ok: false, state: "skipped", backend: null, reason: "burst-cap" };
      }
    }

    cooldownMap.set(payload.dedupKey, { fingerprint, at: nowMs });

    if (inFlight < maxConcurrent) {
      recentDispatches.push(nowMs);
      return runDelivery(win.platform, payload);
    }

    return new Promise((resolve) => {
      pendingQueue.push({
        platform: win.platform,
        payload,
        fingerprint,
        enqueuedAt: nowMs,
        seq: ++nextQueueSeq,
        resolve,
      });
    });
  }

  async function sendTest(customPayload = {}) {
    if (closed) {
      return { ok: false, state: "skipped", backend: null, reason: "closed" };
    }
    if (host?.checking?.()) {
      return { ok: false, state: "skipped", backend: null, reason: "checking" };
    }
    const win = typeof host?.window === "function" ? host.window() : null;
    if (!win) {
      return { ok: false, state: "skipped", backend: null, reason: "no-window" };
    }

    const title = sanitizeText(customPayload?.title) || "Arbor";
    const subtitle = sanitizeText(customPayload?.subtitle ?? "");
    const body = clampBodyText(
      typeof customPayload?.body === "string" && customPayload.body.trim()
        ? customPayload.body
        : "System notifications are working.",
      bodyMaxChars,
    );
    const payload = {
      kind: "test",
      status: "test",
      title,
      subtitle,
      body,
      dedupKey: "test:arbor",
      group: "arbor:test",
      focusAction: null,
      priority: 3,
    };

    try {
      const result = await deliverPlatform(win.platform, payload);
      if (closed) {
        return { ok: false, state: "skipped", backend: result?.backend ?? null, reason: "closed" };
      }
      return result;
    } catch (err) {
      if (closed) {
        return { ok: false, state: "skipped", backend: null, reason: "closed" };
      }
      return {
        ok: false,
        state: "failed",
        backend: null,
        reason: formatExecError(null, err),
      };
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    terminalNotifierProbePromise = null;
    cooldownMap.clear();
    recentDispatches.length = 0;
    while (pendingQueue.length > 0) {
      const item = pendingQueue.shift();
      item.resolve({
        ok: false,
        state: "skipped",
        backend: null,
        reason: "closed",
      });
    }
  }

  return {
    notify,
    sendTest,
    close,
    isClosed() {
      return closed;
    },
  };
}

export function acquireSystemNotifier(host = {}, options = {}, root = globalThis) {
  if (!root || typeof root !== "object") {
    return createSystemNotifier(host, options);
  }
  const existing = root[SYSTEM_NOTIFY_SYMBOL];
  if (existing && typeof existing.isClosed === "function" && !existing.isClosed()) {
    return existing;
  }
  const created = createSystemNotifier(host, options);
  root[SYSTEM_NOTIFY_SYMBOL] = created;
  return created;
}
