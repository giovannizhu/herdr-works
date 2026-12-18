// GPUI-free Antigravity CLI (`agy`) Target adapter (`~/.gemini/antigravity-cli/settings.json`).
// Enforces schema-safe JSON (statusLine is ALWAYS a valid command object, never a boolean;
// usageIndicators is strictly validated against TARGET_OPTION_CONSTRAINTS.antigravity.usageIndicators),
// preserves all unknown/unrelated keys, and writes with POSIX mode 0600.

import {
  getTargetOptionConstraint,
  normalizeTargetNative,
} from "../capabilities.js";
import { cloneSpec } from "../schema.js";
import { msg } from "../i18n.js";
import {
  dirnameOf,
  isWindowsHost,
  isWindowsPath,
  stripTrailingSlash,
} from "../host-scripts.js";
import {
  MANAGED_RUNNER_NEEDLE,
  buildManagedRunnerCommand,
  createJsonManagedRunnerAdapter,
} from "./shared.js";

const VALID_USAGE_INDICATORS = getTargetOptionConstraint("antigravity", "usageIndicators").choices;
const VALID_USAGE_SET = new Set(VALID_USAGE_INDICATORS);

const ANTIGRAVITY_WINDOWS_CMD_NEEDLE =
  "herdr-works/status-bar-editor/runtime/antigravity.cmd";

function resolveWindowsAntigravityCmdPath(runnerPath) {
  const normalized = String(runnerPath ?? "").replace(/\//g, "\\");
  const dir = dirnameOf(normalized).replace(/\//g, "\\");
  if (!dir || dir === ".") return "antigravity.cmd";
  const cleanDir = dir.endsWith("\\") ? dir : `${dir}\\`;
  return `${cleanDir}antigravity.cmd`;
}

function buildAntigravityWindowsLauncherSource(runtimePath, { homeDir = null } = {}) {
  const rawRuntime = String(runtimePath ?? "");
  if (!rawRuntime) {
    throw new Error("Windows Antigravity launcher requires a non-empty runtimePath.");
  }
  if (/["\r\n]/.test(rawRuntime)) {
    throw new Error(
      "Invalid runtimePath for Windows Antigravity launcher: double quotes and newlines are not allowed."
    );
  }

  const normalizedRuntime = rawRuntime.replace(/\//g, "\\");
  let escapedRuntime = null;

  if (/[^\x00-\x7f]/.test(normalizedRuntime) && typeof homeDir === "string" && homeDir.trim()) {
    const normHome = stripTrailingSlash(homeDir).replace(/\//g, "\\");
    const homePrefix = normHome.endsWith("\\") ? normHome : `${normHome}\\`;
    if (normalizedRuntime.toLowerCase().startsWith(homePrefix.toLowerCase())) {
      const suffix = normalizedRuntime.slice(homePrefix.length).replace(/%/g, "%%");
      escapedRuntime = `%USERPROFILE%\\${suffix}`;
    }
  }

  if (escapedRuntime === null) {
    escapedRuntime = normalizedRuntime.replace(/%/g, "%%");
  }

  // Single final command (never `call`): inherits stdin/stdout/stderr and ERRORLEVEL cleanly
  // without `call`'s double-`%` expansion quirk. `%~dp0` resolves runner.mjs without embedding
  // non-ASCII user profile paths into the batch file.
  return `@echo off\r\n"${escapedRuntime}" "%~dp0runner.mjs" --agent=antigravity\r\n`;
}

function buildAntigravityCommand(runtimePath, runnerPath) {
  if (isWindowsPath(runnerPath) || isWindowsPath(runtimePath)) {
    return resolveWindowsAntigravityCmdPath(runnerPath);
  }
  return buildManagedRunnerCommand("antigravity", runtimePath, runnerPath);
}

function hasInvalidUsageIndicators(raw) {
  if (raw === undefined) return false;
  if (!Array.isArray(raw)) return true;
  return raw.some((item) => typeof item !== "string" || !VALID_USAGE_SET.has(item));
}

function buildAntigravityStatusLineObject(spec, runtimePath, runnerPath) {
  const native = normalizeTargetNative("antigravity", spec?.targets?.antigravity?.native);

  // Strictly a schema-valid object (NEVER boolean statusLine) so Agy never hits Settings Error.
  return {
    type: "command",
    command: buildAntigravityCommand(runtimePath, runnerPath),
    enabled: native.enabled,
    ...(native.padding > 0 ? { padding: native.padding } : {}),
    ...(native.stackWithDefault ? { stack_with_default: true } : {}),
  };
}

export const antigravityAdapter = createJsonManagedRunnerAdapter({
  id: "antigravity",
  managedKeys: ["statusLine", "usageIndicators"],
  managedCommandNeedles: [MANAGED_RUNNER_NEEDLE, ANTIGRAVITY_WINDOWS_CMD_NEEDLE],
  writeOptions: { mode: "0600" },
  emptyExtraFields: {
    usageIndicators: null,
    hasUsageIndicators: false,
    invalidUsageIndicators: false,
  },
  buildStatusLine: buildAntigravityStatusLineObject,
  planExtraManagedFiles({ ports, paths, runtime }) {
    if (
      runtime?.runtimePath &&
      (isWindowsHost(ports) ||
        isWindowsPath(paths?.runnerPath) ||
        isWindowsPath(runtime.runtimePath))
    ) {
      return [
        {
          role: "launcher",
          path: resolveWindowsAntigravityCmdPath(paths.runnerPath),
          content: buildAntigravityWindowsLauncherSource(runtime.runtimePath, {
            homeDir: ports?.home?.(),
          }),
          action: "write",
        },
      ];
    }
    return [];
  },
  inspectExtra(parsed) {
    const hasUsageIndicators = Object.prototype.hasOwnProperty.call(parsed, "usageIndicators");
    const invalidUsageIndicators = hasInvalidUsageIndicators(parsed.usageIndicators);
    const usageIndicators = Array.isArray(parsed.usageIndicators)
      ? normalizeTargetNative("antigravity", { usageIndicators: parsed.usageIndicators }).usageIndicators
      : null;
    return { usageIndicators, hasUsageIndicators, invalidUsageIndicators };
  },
  extractDetectedNative(sl, extras) {
    return normalizeTargetNative("antigravity", {
      ...sl,
      usageIndicators: extras.usageIndicators ?? [],
    });
  },
  extractFallbackDetectedNative(extras) {
    return extras.usageIndicators ? { usageIndicators: extras.usageIndicators } : null;
  },
  collectExtraWarnings(inspection, warnings) {
    if (inspection.invalidUsageIndicators) {
      warnings.push(msg("antigravity.warn.usageIndicatorsNormalized"));
    }
  },
  patchExtraDoc(baseDoc, spec, inspection) {
    const nextIndicators = normalizeTargetNative("antigravity", spec?.targets?.antigravity?.native).usageIndicators;
    if (nextIndicators.length > 0 || inspection.hasUsageIndicators) {
      baseDoc.usageIndicators = nextIndicators;
    } else {
      delete baseDoc.usageIndicators;
    }
  },
  extractBackupFragment(inspection) {
    if (!inspection.statusLine && !inspection.hasUsageIndicators) return null;
    return {
      statusLine: inspection.statusLine ? cloneSpec(inspection.statusLine) : null,
      usageIndicators: Array.isArray(inspection.usageIndicators)
        ? [...inspection.usageIndicators]
        : null,
    };
  },
});
