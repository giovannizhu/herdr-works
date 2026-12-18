// GPUI-free Codex CLI Target adapter (`~/.codex/config.toml` -> `[tui] status_line`, `status_line_use_colors`).
// Comment-preserving surgical TOML patching with zero Node/Bun runtime dependency and atomic CAS apply.

import { getTargetDefinition, normalizeTargetNative } from "../capabilities.js";
import { editorDataPaths, stripTrailingSlash } from "../host-scripts.js";
import { CODEX_DEFAULT_ITEMS, normalizeCodexItemList } from "../codex-items.js";
import { msg } from "../i18n.js";
import {
  parseTuiStatusLine,
  patchTuiStatusLine,
  patchTuiStatusLinePartial,
  removeTuiStatusLine,
  stripEmptyTuiTable,
} from "../toml-patch.js";
import {
  applyTargetPlan,
  assertCasMatches,
  computeUnifiedDiffLines,
  writeTargetConfigAtomic,
  messageError,
} from "./shared.js";

const CODEX_TARGET = getTargetDefinition("codex");
const PROVIDER_NOTICE = msg("codex.warn.providerPreserved");

function stripManagedCodexContent(rawText) {
  if (!rawText || !rawText.trim()) return "";
  try {
    const withoutKeys = removeTuiStatusLine(rawText);
    return stripEmptyTuiTable(withoutKeys);
  } catch {
    return rawText.trim();
  }
}

function applyCodexManagedRestore(currentRaw, backupRaw) {
  const parsedBackup = parseTuiStatusLine(backupRaw);
  if (parsedBackup.error) {
    return backupRaw;
  }
  return patchTuiStatusLinePartial(currentRaw, {
    includeStatusLine: parsedBackup.hasStatusLineKey,
    items: parsedBackup.statusLine || [],
    includeUseColors: parsedBackup.hasUseColorsKey,
    useColors: parsedBackup.useColors !== false,
  });
}

export const codexAdapter = {
  id: CODEX_TARGET.id,
  label: CODEX_TARGET.label,
  fullName: CODEX_TARGET.fullName,
  tier: CODEX_TARGET.tier,
  implemented: true,
  resetAction: "reset",
  requiresOriginalBackupForReset: true,
  writeOptions: null,

  configPath(ports) {
    return `${stripTrailingSlash(ports.home())}/${CODEX_TARGET.configRelPath}`;
  },

  specPath(ports) {
    return editorDataPaths(ports.appHome()).specPath;
  },

  normalizeNativeOptions(raw, base = null) {
    return normalizeTargetNative(CODEX_TARGET.id, raw, base, {
      normalizeField: { items: (list) => normalizeCodexItemList(list).items },
    });
  },

  async inspect(ports) {
    const configPath = this.configPath(ports);
    const rawText = await ports.readTextFile(configPath);

    if (rawText === null || rawText === undefined) {
      return {
        target: "codex",
        configPath,
        existed: false,
        rawText: null,
        hasTuiTable: false,
        hasStatusLineKey: false,
        hasUseColorsKey: false,
        items: [...CODEX_DEFAULT_ITEMS],
        rawItems: null,
        useColors: true,
        hasStatusLineProvider: false,
        statusLineProvider: null,
        providerNotice: null,
        normalizedAliases: [],
        unknownItems: [],
        adoptionState: "default",
        error: null,
      };
    }

    const parsed = parseTuiStatusLine(rawText);
    if (parsed.error) {
      return {
        target: "codex",
        configPath,
        existed: true,
        rawText,
        hasTuiTable: parsed.hasTuiTable,
        hasStatusLineKey: parsed.hasStatusLineKey,
        hasUseColorsKey: parsed.hasUseColorsKey,
        items: [...CODEX_DEFAULT_ITEMS],
        rawItems: null,
        useColors: parsed.useColors ?? true,
        hasStatusLineProvider: parsed.hasStatusLineProvider,
        statusLineProvider: parsed.statusLineProvider,
        providerNotice: parsed.hasStatusLineProvider ? PROVIDER_NOTICE : null,
        normalizedAliases: [],
        unknownItems: [],
        adoptionState: "error",
        error: msg("adapter.error.cannotParse", { path: configPath, detail: parsed.error }),
      };
    }

    const normalized = parsed.hasStatusLineKey
      ? normalizeCodexItemList(parsed.statusLine || [])
      : { items: [...CODEX_DEFAULT_ITEMS], normalizedAliases: [], unknownItems: [] };

    const adoptionState =
      parsed.hasStatusLineKey || parsed.hasUseColorsKey
        ? "managed"
        : parsed.hasStatusLineProvider
          ? "external"
          : "default";

    return {
      target: "codex",
      configPath,
      existed: true,
      rawText,
      hasTuiTable: parsed.hasTuiTable,
      hasStatusLineKey: parsed.hasStatusLineKey,
      hasUseColorsKey: parsed.hasUseColorsKey,
      items: normalized.items,
      rawItems: parsed.statusLine,
      useColors: parsed.useColors !== null ? parsed.useColors : true,
      hasStatusLineProvider: parsed.hasStatusLineProvider,
      statusLineProvider: parsed.statusLineProvider,
      providerNotice: parsed.hasStatusLineProvider ? PROVIDER_NOTICE : null,
      normalizedAliases: normalized.normalizedAliases,
      unknownItems: normalized.unknownItems,
      adoptionState,
      error: null,
    };
  },

  async planApply(ports, spec) {
    const inspection = await this.inspect(ports);
    const paths = editorDataPaths(ports.appHome());
    const warnings = [];
    const errors = [];

    if (inspection.adoptionState === "error") {
      errors.push(inspection.error || msg("codex.error.malformedStatusLine"));
    }
    if (inspection.hasStatusLineProvider) {
      warnings.push(PROVIDER_NOTICE);
    }
    if (inspection.unknownItems?.length) {
      warnings.push(msg("codex.warn.unknownItems", { items: inspection.unknownItems.join(", ") }));
    }

    const codexOptions = this.normalizeNativeOptions(spec?.targets?.codex);

    const beforeText = inspection.rawText ?? "";
    let nextRawText = beforeText;
    if (errors.length === 0) {
      try {
        nextRawText = patchTuiStatusLine(inspection.rawText, {
          items: codexOptions.items,
          useColors: codexOptions.useColors,
        });
      } catch (err) {
        errors.push(err?.message || String(err));
      }
    }

    const diffLines = computeUnifiedDiffLines(beforeText, nextRawText);

    return {
      target: CODEX_TARGET.id,
      targetLabel: CODEX_TARGET.fullName,
      canConfirm: errors.length === 0,
      warnings,
      errors,
      inspection,
      configPath: inspection.configPath,
      specPath: paths.specPath,
      runnerPath: null,
      runtimePath: null,
      runtimeName: null,
      expectedRawText: inspection.rawText ?? null,
      beforeText,
      nextRawText,
      diffLines,
      files: [
        { role: "spec", path: paths.specPath, action: "write" },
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
      deployRunner: false,
      writeOptions: null,
    });
  },

  canReset(inspection, hasOriginalBackup = false) {
    return Boolean(
      inspection &&
        inspection.adoptionState !== "error" &&
        inspection.existed &&
        Boolean(hasOriginalBackup) &&
        (inspection.hasStatusLineKey || inspection.hasUseColorsKey)
    );
  },

  async planReset(ports, { requireOriginalBackup = false, hasOriginalBackup = true } = {}) {
    const inspection = await this.inspect(ports);
    const errors = [];
    if (inspection.adoptionState === "error") {
      errors.push(inspection.error);
    } else if (requireOriginalBackup && !hasOriginalBackup) {
      errors.push(msg("codex.error.resetWithoutOriginal"));
    }

    const beforeText = inspection.rawText ?? "";
    let nextRawText = beforeText;
    if (errors.length === 0 && inspection.existed) {
      nextRawText = removeTuiStatusLine(inspection.rawText);
    }

    const effectiveHasOriginal = !requireOriginalBackup || Boolean(hasOriginalBackup);
    return {
      target: CODEX_TARGET.id,
      targetLabel: CODEX_TARGET.fullName,
      canConfirm: errors.length === 0 && this.canReset(inspection, effectiveHasOriginal),
      errors,
      warnings: [],
      inspection,
      configPath: inspection.configPath,
      expectedRawText: inspection.rawText ?? null,
      nextRawText,
      diffLines: computeUnifiedDiffLines(beforeText, nextRawText),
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
      writeOptions: null,
    });
    return {
      target: "codex",
      inspection: await this.inspect(ports),
    };
  },

  extractBackupFragment(inspection) {
    if (!inspection) return null;
    return {
      hasTuiTable: Boolean(inspection.hasTuiTable),
      hasStatusLineKey: Boolean(inspection.hasStatusLineKey),
      hasUseColorsKey: Boolean(inspection.hasUseColorsKey),
      items: Array.isArray(inspection.rawItems) ? [...inspection.rawItems] : null,
      useColors: inspection.useColors ?? true,
      statusLineProvider: inspection.statusLineProvider ?? null,
    };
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
        errors.push(msg("adapter.error.alreadyAbsent", { target: this.fullName }));
        return { action: "noop", nextRawText: "", warnings, errors };
      }
      const stripped = stripManagedCodexContent(currentRaw);
      if (!stripped) {
        return { action: "delete", nextRawText: "", warnings, errors };
      }
      try {
        const nextRawText = removeTuiStatusLine(currentRaw);
        warnings.push(msg("codex.warn.unrelatedToml", { path: configPath }));
        return { action: "write", nextRawText, warnings, errors };
      } catch (err) {
        errors.push(
          msg("codex.error.cannotRemoveMalformed", { path: configPath, detail: err?.message || String(err) })
        );
        return { action: "noop", nextRawText: currentRaw ?? "", warnings, errors };
      }
    }

    const backupContent = backup.content ?? "";
    if (!inspection.existed) {
      return { action: "write", nextRawText: backupContent, warnings, errors };
    }

    const curUnrelated = stripManagedCodexContent(currentRaw);
    const bakUnrelated = stripManagedCodexContent(backupContent);
    if (curUnrelated !== bakUnrelated) {
      try {
        const nextRawText = applyCodexManagedRestore(currentRaw, backupContent);
        warnings.push(msg("codex.warn.preservedToml", { path: configPath }));
        return { action: "write", nextRawText, warnings, errors };
      } catch (err) {
        warnings.push(
          msg("codex.warn.malformedRestoreFull", { path: configPath, detail: err?.message || String(err) })
        );
        return { action: "write", nextRawText: backupContent, warnings, errors };
      }
    }

    return { action: "write", nextRawText: backupContent, warnings, errors };
  },
};
