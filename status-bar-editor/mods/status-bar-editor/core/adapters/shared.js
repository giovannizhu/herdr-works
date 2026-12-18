// Shared GPUI-free Target adapter foundation:
// - Shell quoting, managed runner detection, unified diff engine
// - Unified atomic CAS write and Apply transaction across all Targets
// - Parameterized JSON-settings + Managed Runner adapter factory (Claude Code, Antigravity CLI)

import {
  dirnameOf,
  editorDataPaths,
  isWindowsPath,
  makeCasError,
  resolveNodeRuntime,
  stripTrailingSlash,
} from "../host-scripts.js";
import { getTargetDefinition, normalizeTargetNative } from "../capabilities.js";
import { cloneSpec } from "../schema.js";
import { buildManagedRunnerSource } from "../runtime-bundle.js";
import { localizeMessage, msg } from "../i18n.js";

// Guard errors keep an English `message` for logs and carry the translatable
// descriptor in `err.i18n` for the view (ADR 0006).
export function messageError(messages, fallback) {
  const list = (Array.isArray(messages) ? messages : [messages]).filter(Boolean);
  const descriptor = list.length > 0 ? msg("common.list", { items: list }) : fallback;
  const err = new Error(localizeMessage("en", descriptor));
  err.i18n = descriptor;
  return err;
}

export const MANAGED_RUNNER_NEEDLE = "herdr-works/status-bar-editor/runtime/runner.mjs";

function quoteShellPath(p) {
  const raw = String(p ?? "");
  if (isWindowsPath(raw)) {
    const normalized = raw.replace(/\\/g, "/");
    return `"${normalized.replace(/"/g, '\\"')}"`;
  }
  return `"${raw.replace(/(["\\$`])/g, "\\$1")}"`;
}

export function buildManagedRunnerCommand(agentId, runtimePath, runnerPath) {
  return `${quoteShellPath(runtimePath)} ${quoteShellPath(runnerPath)} --agent=${agentId}`;
}

function isManagedRunnerCommand(cmd, needle = MANAGED_RUNNER_NEEDLE) {
  if (typeof cmd !== "string" || !cmd) return false;
  const needles = Array.isArray(needle) ? needle : [needle];
  const normCmd = cmd.replace(/\\/g, "/");
  const isWinCmd =
    isWindowsPath(cmd) ||
    /[A-Za-z]:\//.test(normCmd) ||
    /\.cmd(?:\b|["'\s]|$)/i.test(normCmd);
  const lowerCmd = isWinCmd ? normCmd.toLowerCase() : null;
  for (const item of needles) {
    if (typeof item !== "string" || !item) continue;
    const normNeedle = item.replace(/\\/g, "/");
    if (normCmd.includes(normNeedle)) return true;
    if (isWinCmd || isWindowsPath(item) || /\.cmd$/i.test(normNeedle)) {
      if ((lowerCmd ?? normCmd.toLowerCase()).includes(normNeedle.toLowerCase())) {
        return true;
      }
    }
  }
  return false;
}

export function computeUnifiedDiffLines(beforeText, afterText, { contextLines = 3 } = {}) {
  const before = beforeText ? beforeText.replace(/\r\n/g, "\n").split("\n") : [];
  const after = afterText ? afterText.replace(/\r\n/g, "\n").split("\n") : [];
  if (before.length && before[before.length - 1] === "") before.pop();
  if (after.length && after[after.length - 1] === "") after.pop();

  // LCS diff for clean unified before/after view on config files
  const m = before.length;
  const n = after.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (before[i] === after[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }

  const raw = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (before[i] === after[j]) {
      raw.push({ kind: "context", text: before[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ kind: "remove", text: before[i] });
      i += 1;
    } else {
      raw.push({ kind: "add", text: after[j] });
      j += 1;
    }
  }
  while (i < m) {
    raw.push({ kind: "remove", text: before[i] });
    i += 1;
  }
  while (j < n) {
    raw.push({ kind: "add", text: after[j] });
    j += 1;
  }

  // Keep changed lines plus surrounding context
  const keep = new Uint8Array(raw.length);
  let hasChanges = false;
  for (let idx = 0; idx < raw.length; idx += 1) {
    if (raw[idx].kind !== "context") {
      hasChanges = true;
      const start = Math.max(0, idx - contextLines);
      const end = Math.min(raw.length - 1, idx + contextLines);
      for (let k = start; k <= end; k += 1) keep[k] = 1;
    }
  }

  if (!hasChanges) {
    return [{ kind: "meta", text: "(no changes to target config file)" }];
  }

  const trimmed = [];
  let skipping = false;
  for (let idx = 0; idx < raw.length; idx += 1) {
    if (keep[idx]) {
      skipping = false;
      trimmed.push(raw[idx]);
    } else if (!skipping) {
      skipping = true;
      trimmed.push({ kind: "meta", text: "…" });
    }
  }
  return trimmed;
}

async function writeEditorManagedFile(ports, filePath, nextText) {
  const current = await ports.readTextFile(filePath);
  if (current === nextText) return;
  const dir = dirnameOf(filePath);
  if (dir && dir !== "." && ports.mkdir) await ports.mkdir(dir, { recursive: true });
  await ports.writeTextFile(filePath, nextText, current ?? null);
}

export async function assertCasMatches(ports, filePath, expectedRawText) {
  const currentTarget = await ports.readTextFile(filePath);
  if ((currentTarget ?? null) !== (expectedRawText ?? null)) {
    throw makeCasError(filePath);
  }
  return currentTarget ?? null;
}

export async function writeTargetConfigAtomic(
  ports,
  { configPath, nextRawText, expectedRawText, writeOptions = null }
) {
  const targetDir = dirnameOf(configPath);
  if (targetDir && targetDir !== "." && ports.mkdir) {
    try {
      await ports.mkdir(targetDir, { recursive: true });
    } catch {
      // HostPorts.writeTextFile handles outside-appHome mkdir fallback
    }
  }
  if (writeOptions) {
    await ports.writeTextFile(configPath, nextRawText, expectedRawText, writeOptions);
  } else {
    await ports.writeTextFile(configPath, nextRawText, expectedRawText);
  }
}

// Unified atomic CAS Apply transaction shared by all 4 Target adapters.
export async function applyTargetPlan(
  ports,
  adapter,
  spec,
  plan,
  {
    beforeWriteHook = null,
    timestamp = null,
    deployRunner = false,
    skipUnchangedTargetWrite = false,
    writeOptions = null,
  } = {}
) {
  if (!plan || !plan.canConfirm) {
    throw messageError(plan?.errors, msg("error.applyNotConfirmable"));
  }

  if (typeof beforeWriteHook === "function") {
    await beforeWriteHook({ target: adapter.id, plan, spec });
  }

  const nowIso = timestamp || new Date().toISOString();
  const specToSave = { ...spec, updatedAt: nowIso };
  const specJson = `${JSON.stringify(specToSave, null, 2)}\n`;

  // Fail fast if Target config changed concurrently before deploying editor-managed files
  await assertCasMatches(ports, plan.configPath, plan.expectedRawText);

  // Deploy spec.json (and Managed Runner when required) before patching Target config
  await writeEditorManagedFile(ports, plan.specPath, specJson);
  const writtenFiles = [plan.specPath];

  if (deployRunner) {
    const runnerSource = buildManagedRunnerSource();
    await writeEditorManagedFile(ports, plan.runnerPath, runnerSource);
    writtenFiles.push(plan.runnerPath);
  }

  if (Array.isArray(plan.extraManagedFiles) && plan.extraManagedFiles.length > 0) {
    for (const entry of plan.extraManagedFiles) {
      if (!entry || typeof entry.path !== "string" || !entry.path) continue;
      await writeEditorManagedFile(ports, entry.path, String(entry.content ?? ""));
      writtenFiles.push(entry.path);
    }
  }

  if (!skipUnchangedTargetWrite || plan.nextRawText !== plan.expectedRawText) {
    await writeTargetConfigAtomic(ports, {
      configPath: plan.configPath,
      nextRawText: plan.nextRawText,
      expectedRawText: plan.expectedRawText,
      writeOptions: writeOptions ?? adapter.writeOptions ?? null,
    });
    writtenFiles.push(plan.configPath);
  }

  const updatedInspection = await adapter.inspect(ports);
  return {
    target: adapter.id,
    inspection: updatedInspection,
    writtenFiles,
    specSaved: specToSave,
  };
}

function stableStringify(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

function tryParseJsonObject(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) return null;
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Non-object or malformed JSON
  }
  return null;
}

function stripJsonManagedKeys(obj, managedKeys) {
  const out = {};
  const managed = new Set(managedKeys);
  for (const key of Object.keys(obj)) {
    if (!managed.has(key)) {
      out[key] = obj[key];
    }
  }
  return out;
}

// Parameterized factory for JSON-settings + Managed Runner Targets (Claude Code, Antigravity CLI).
export function createJsonManagedRunnerAdapter({
  id,
  label,
  fullName,
  tier,
  configRelPath,
  managedKeys = ["statusLine"],
  managedCommandNeedles = [MANAGED_RUNNER_NEEDLE],
  writeOptions = null,
  emptyExtraFields = null,
  normalizeNativeOptions = null,
  buildStatusLine,
  planExtraManagedFiles = null,
  inspectExtra = null,
  extractDetectedNative,
  extractFallbackDetectedNative = null,
  collectExtraWarnings = null,
  patchExtraDoc = null,
  extractBackupFragment = null,
}) {
  const targetDef = getTargetDefinition(id);
  const resolvedLabel = label ?? targetDef?.label ?? id;
  const resolvedFullName = fullName ?? targetDef?.fullName ?? resolvedLabel;
  const resolvedTier = tier ?? targetDef?.tier ?? 1;
  const resolvedConfigRelPath = configRelPath ?? targetDef?.configRelPath ?? "";
  const normalizeNative =
    typeof normalizeNativeOptions === "function"
      ? normalizeNativeOptions
      : (raw, base = null) => normalizeTargetNative(id, raw, base);
  const normalizedManagedKeys = Object.freeze([...managedKeys]);
  const normalizedManagedNeedles = Object.freeze(
    Array.isArray(managedCommandNeedles)
      ? [...managedCommandNeedles]
      : [managedCommandNeedles || MANAGED_RUNNER_NEEDLE]
  );
  const frozenWriteOptions = writeOptions ? Object.freeze({ ...writeOptions }) : null;
  const defaultExtras = emptyExtraFields ? { ...emptyExtraFields } : {};

  return {
    id,
    label: resolvedLabel,
    fullName: resolvedFullName,
    tier: resolvedTier,
    implemented: true,
    resetAction: "reset",
    writeOptions: frozenWriteOptions,
    managedKeys: normalizedManagedKeys,

    configPath(ports) {
      return `${stripTrailingSlash(ports.home())}/${resolvedConfigRelPath}`;
    },

    specPath(ports) {
      return editorDataPaths(ports.appHome()).specPath;
    },

    runnerPath(ports) {
      return editorDataPaths(ports.appHome()).runnerPath;
    },

    normalizeNativeOptions(raw, base = null) {
      return normalizeNative(raw, base);
    },

    async inspect(ports) {
      const configPath = this.configPath(ports);
      const rawText = await ports.readTextFile(configPath);
      if (rawText === null || rawText === undefined) {
        return {
          target: id,
          configPath,
          existed: false,
          rawText: null,
          parsedConfig: {},
          statusLine: null,
          ...defaultExtras,
          invalidStatusLine: false,
          adoptionState: "default",
          externalCommand: null,
          detectedNative: null,
          error: null,
        };
      }

      const trimmed = rawText.trim();
      if (!trimmed) {
        return {
          target: id,
          configPath,
          existed: true,
          rawText,
          parsedConfig: {},
          statusLine: null,
          ...defaultExtras,
          invalidStatusLine: false,
          adoptionState: "default",
          externalCommand: null,
          detectedNative: null,
          error: null,
        };
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Root JSON value must be an object");
        }
      } catch (err) {
        return {
          target: id,
          configPath,
          existed: true,
          rawText,
          parsedConfig: null,
          statusLine: null,
          ...defaultExtras,
          invalidStatusLine: false,
          adoptionState: "error",
          externalCommand: null,
          detectedNative: null,
          error: msg("adapter.error.cannotParse", { path: configPath, detail: err.message }),
        };
      }

      const extras = inspectExtra ? inspectExtra(parsed) : defaultExtras;
      const fallbackNative = extractFallbackDetectedNative
        ? extractFallbackDetectedNative(extras)
        : null;

      const hasStatusLineKey = Object.prototype.hasOwnProperty.call(parsed, "statusLine");
      const sl = parsed.statusLine;
      if (!hasStatusLineKey || sl === undefined) {
        return {
          target: id,
          configPath,
          existed: true,
          rawText,
          parsedConfig: parsed,
          statusLine: null,
          ...extras,
          invalidStatusLine: false,
          adoptionState: "default",
          externalCommand: null,
          detectedNative: fallbackNative,
          error: null,
        };
      }

      if (!sl || typeof sl !== "object" || Array.isArray(sl)) {
        return {
          target: id,
          configPath,
          existed: true,
          rawText,
          parsedConfig: parsed,
          statusLine: sl,
          ...extras,
          invalidStatusLine: true,
          adoptionState: "external",
          externalCommand: JSON.stringify(sl),
          detectedNative: fallbackNative,
          error: null,
        };
      }

      const cmd = typeof sl.command === "string" ? sl.command : "";
      const isManaged = isManagedRunnerCommand(cmd, normalizedManagedNeedles);
      const detectedNative = extractDetectedNative(sl, extras);

      return {
        target: id,
        configPath,
        existed: true,
        rawText,
        parsedConfig: parsed,
        statusLine: sl,
        ...extras,
        invalidStatusLine: false,
        adoptionState: isManaged ? "managed" : "external",
        externalCommand: isManaged ? null : (cmd || JSON.stringify(sl)),
        detectedNative,
        error: null,
      };
    },

    async planApply(ports, spec, options = {}) {
      const inspection = await this.inspect(ports);
      const paths = editorDataPaths(ports.appHome());
      const runtime = options.runtimeOverride
        ? { runtimePath: options.runtimeOverride, runtimeName: "node", error: null }
        : await resolveNodeRuntime(ports);

      const warnings = [];
      const errors = [];

      if (inspection.adoptionState === "error") {
        errors.push(inspection.error || msg("adapter.error.invalidSettingsJson", { target: resolvedFullName }));
      }
      if (!runtime.runtimePath) {
        errors.push(runtime.error || msg("adapter.error.noRuntime"));
      }
      if (inspection.invalidStatusLine) {
        warnings.push(
          msg("adapter.warn.invalidStatusLine", { command: inspection.externalCommand })
        );
      } else if (inspection.adoptionState === "external" && inspection.externalCommand) {
        warnings.push(
          msg("adapter.warn.externalStatusLine", { command: inspection.externalCommand })
        );
      }
      if (collectExtraWarnings) {
        collectExtraWarnings(inspection, warnings);
      }

      const baseDoc = inspection.parsedConfig
        ? JSON.parse(JSON.stringify(inspection.parsedConfig))
        : {};
      const statusLineObj = runtime.runtimePath
        ? buildStatusLine(spec, runtime.runtimePath, paths.runnerPath)
        : null;

      if (statusLineObj) {
        baseDoc.statusLine = statusLineObj;
      }
      if (patchExtraDoc) {
        patchExtraDoc(baseDoc, spec, inspection);
      }

      const nextRawText = `${JSON.stringify(baseDoc, null, 2)}\n`;
      const beforeText = inspection.rawText ?? "";
      const diffLines = computeUnifiedDiffLines(beforeText, nextRawText);
      const rawExtraFiles =
        typeof planExtraManagedFiles === "function"
          ? planExtraManagedFiles({ ports, spec, paths, runtime })
          : [];
      const extraManagedFiles = Array.isArray(rawExtraFiles)
        ? rawExtraFiles
            .filter((entry) => entry && typeof entry.path === "string" && entry.path)
            .map((entry) => ({
              role: entry.role || "extra",
              path: entry.path,
              content: String(entry.content ?? ""),
              action: entry.action || "write",
            }))
        : [];

      return {
        target: id,
        targetLabel: resolvedFullName,
        canConfirm: errors.length === 0,
        warnings,
        errors,
        inspection,
        configPath: inspection.configPath,
        specPath: paths.specPath,
        runnerPath: paths.runnerPath,
        runtimePath: runtime.runtimePath,
        runtimeName: runtime.runtimeName,
        expectedRawText: inspection.rawText ?? null,
        beforeText,
        nextRawText,
        diffLines,
        extraManagedFiles,
        files: [
          { role: "spec", path: paths.specPath, action: "write" },
          { role: "runner", path: paths.runnerPath, action: "write" },
          ...extraManagedFiles.map(({ role, path, action }) => ({ role, path, action })),
          {
            role: "target-config",
            path: inspection.configPath,
            action: inspection.existed ? "patch" : "create",
          },
        ],
      };
    },

    async apply(ports, spec, plan, options = {}) {
      return applyTargetPlan(ports, this, spec, plan, {
        ...options,
        deployRunner: true,
        writeOptions: frozenWriteOptions,
      });
    },

    canReset(inspection, _hasOriginalBackup = false) {
      return Boolean(
        inspection &&
          inspection.adoptionState !== "error" &&
          inspection.existed &&
          inspection.adoptionState === "managed"
      );
    },

    async planReset(ports, _options = {}) {
      const inspection = await this.inspect(ports);
      const errors = [];
      if (inspection.adoptionState === "error") {
        errors.push(inspection.error);
      } else if (inspection.adoptionState === "external") {
        errors.push(
          msg("adapter.error.resetExternal", { target: resolvedFullName, path: `~/${resolvedConfigRelPath}` })
        );
      }
      const baseDoc = inspection.parsedConfig
        ? JSON.parse(JSON.stringify(inspection.parsedConfig))
        : {};
      for (const key of normalizedManagedKeys) {
        delete baseDoc[key];
      }
      const nextRawText = `${JSON.stringify(baseDoc, null, 2)}\n`;
      return {
        target: id,
        targetLabel: resolvedFullName,
        canConfirm: errors.length === 0 && this.canReset(inspection),
        errors,
        warnings: [],
        inspection,
        configPath: inspection.configPath,
        expectedRawText: inspection.rawText ?? null,
        nextRawText,
        diffLines: computeUnifiedDiffLines(inspection.rawText ?? "", nextRawText),
      };
    },

    async reset(ports, plan) {
      if (!plan || !plan.canConfirm) {
        throw messageError(plan?.errors, msg("error.nothingToReset"));
      }
      await assertCasMatches(ports, plan.configPath, plan.expectedRawText);
      await writeTargetConfigAtomic(ports, {
        configPath: plan.configPath,
        nextRawText: plan.nextRawText,
        expectedRawText: plan.expectedRawText,
        writeOptions: frozenWriteOptions,
      });
      return {
        target: id,
        inspection: await this.inspect(ports),
      };
    },

    extractBackupFragment(inspection) {
      if (!inspection) return null;
      if (extractBackupFragment) return extractBackupFragment(inspection);
      return inspection.statusLine ? cloneSpec(inspection.statusLine) : null;
    },

    validateRestoreDelete(_currentRaw, _configPath) {
      return { ok: true };
    },

    mergeBackupRestore(inspection, backup) {
      const currentRaw = inspection.rawText ?? null;
      const configPath = inspection.configPath;
      const warnings = [];
      const errors = [];

      if (!backup.existed) {
        if (!inspection.existed) {
          errors.push(msg("adapter.error.alreadyAbsent", { target: resolvedFullName }));
          return { action: "noop", nextRawText: "", warnings, errors };
        }
        const curObj = tryParseJsonObject(currentRaw);
        const unrelated = curObj ? stripJsonManagedKeys(curObj, normalizedManagedKeys) : null;
        if (curObj && Object.keys(unrelated).length === 0) {
          return { action: "delete", nextRawText: "", warnings, errors };
        }
        if (curObj) {
          warnings.push(msg("adapter.warn.unrelatedAdded", { path: configPath }));
          return {
            action: "write",
            nextRawText: `${JSON.stringify(unrelated, null, 2)}\n`,
            warnings,
            errors,
          };
        }
        return { action: "delete", nextRawText: "", warnings, errors };
      }

      const backupContent = backup.content ?? "";
      if (!inspection.existed) {
        return { action: "write", nextRawText: backupContent, warnings, errors };
      }

      const curObj = tryParseJsonObject(currentRaw);
      const bakObj = tryParseJsonObject(backupContent);
      if (
        curObj &&
        bakObj &&
        stableStringify(stripJsonManagedKeys(curObj, normalizedManagedKeys)) !==
          stableStringify(stripJsonManagedKeys(bakObj, normalizedManagedKeys))
      ) {
        const merged = cloneSpec(curObj);
        for (const key of normalizedManagedKeys) {
          if (Object.prototype.hasOwnProperty.call(bakObj, key)) {
            merged[key] = cloneSpec(bakObj[key]);
          } else {
            delete merged[key];
          }
        }
        warnings.push(msg("adapter.warn.preservedUnrelated", { path: configPath }));
        return {
          action: "write",
          nextRawText: `${JSON.stringify(merged, null, 2)}\n`,
          warnings,
          errors,
        };
      }

      return { action: "write", nextRawText: backupContent, warnings, errors };
    },
  };
}
