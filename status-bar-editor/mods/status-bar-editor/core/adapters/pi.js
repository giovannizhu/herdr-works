// GPUI-free Pi Coding Agent Target adapter (`~/.pi/agent/extensions/herdr-status-bar.js`).
// Implements extension directory scan, footer collision detection, diff planning, atomic CAS apply, and non-destructive reset.

import { getTargetDefinition, normalizeTargetNative } from "../capabilities.js";
import { dirnameOf, editorDataPaths, stripTrailingSlash } from "../host-scripts.js";
import { msg } from "../i18n.js";
import {
  PI_MANAGED_MARKER,
  buildPiExtensionSource,
} from "../pi-extension-bundle.js";
import {
  applyTargetPlan,
  assertCasMatches,
  computeUnifiedDiffLines,
  messageError,
} from "./shared.js";

const PI_TARGET = getTargetDefinition("pi");
const PI_EXTENSIONS_REL_DIR = dirnameOf(PI_TARGET.configRelPath);
const PI_EXTENSION_FILENAME = PI_TARGET.configRelPath.slice(PI_EXTENSIONS_REL_DIR.length + 1);

const COMMENT_OR_STRING_RE = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const SET_FOOTER_CALL_RE = /\bsetFooter\s*\(/;

function stripJsComments(source) {
  return String(source ?? "").replace(COMMENT_OR_STRING_RE, (match, quoted) => (quoted ? quoted : " "));
}

function callsSetFooter(source) {
  if (typeof source !== "string" || !source.includes("setFooter")) return false;
  return SET_FOOTER_CALL_RE.test(stripJsComments(source));
}

function hasManagedMarker(source) {
  return typeof source === "string" && source.includes(PI_MANAGED_MARKER);
}

async function scanPeerExtensions(ports, extensionsDir) {
  if (!ports?.readdir) return [];
  let entries;
  try {
    entries = await ports.readdir(extensionsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  if (!Array.isArray(entries) || entries.length === 0) return [];

  const candidates = [];
  for (const entry of entries) {
    const name = typeof entry === "string" ? entry : entry?.name;
    if (!name || name.startsWith(".")) continue;
    const isDir = typeof entry === "object" && entry !== null && typeof entry.isDirectory === "function"
      ? entry.isDirectory()
      : false;

    if (isDir) {
      candidates.push({ relName: `${name}/index.js`, fullPath: `${extensionsDir}/${name}/index.js` });
      candidates.push({ relName: `${name}/index.ts`, fullPath: `${extensionsDir}/${name}/index.ts` });
    } else if (name !== PI_EXTENSION_FILENAME && (name.endsWith(".js") || name.endsWith(".ts"))) {
      candidates.push({ relName: name, fullPath: `${extensionsDir}/${name}` });
    }
  }

  const competing = [];
  for (const candidate of candidates) {
    let text = null;
    try {
      text = await ports.readTextFile(candidate.fullPath);
    } catch {
      text = null;
    }
    if (text && callsSetFooter(text)) {
      competing.push(candidate.relName);
    }
  }

  competing.sort((a, b) => a.localeCompare(b));
  return competing;
}

export const piAdapter = {
  id: PI_TARGET.id,
  label: PI_TARGET.label,
  fullName: PI_TARGET.fullName,
  tier: PI_TARGET.tier,
  implemented: true,
  resetAction: "delete",
  writeOptions: null,

  extensionsDir(ports) {
    return `${stripTrailingSlash(ports.home())}/${PI_EXTENSIONS_REL_DIR}`;
  },

  configPath(ports) {
    return `${stripTrailingSlash(ports.home())}/${PI_TARGET.configRelPath}`;
  },

  specPath(ports) {
    return editorDataPaths(ports.appHome()).specPath;
  },

  normalizeNativeOptions(raw, base = null) {
    return normalizeTargetNative(PI_TARGET.id, raw, base);
  },

  async inspect(ports) {
    const extensionsDir = this.extensionsDir(ports);
    const configPath = this.configPath(ports);
    const rawText = await ports.readTextFile(configPath);
    const existed = rawText !== null && rawText !== undefined;
    const managedInstalled = existed && hasManagedMarker(rawText);
    const externalOwnFile = existed && !managedInstalled;
    const competingExtensions = await scanPeerExtensions(ports, extensionsDir);

    let adoptionState = "default";
    if (competingExtensions.length > 0) {
      adoptionState = "conflict";
    } else if (managedInstalled) {
      adoptionState = "managed";
    } else if (externalOwnFile) {
      adoptionState = "external";
    }

    return {
      target: "pi",
      configPath,
      extensionsDir,
      existed,
      rawText: existed ? rawText : null,
      managedInstalled,
      externalOwnFile,
      competingExtensions,
      adoptionState,
      error: null,
    };
  },

  async planApply(ports, spec, _options = {}) {
    const inspection = await this.inspect(ports);
    const paths = editorDataPaths(ports.appHome());
    const piNative = normalizeTargetNative(PI_TARGET.id, spec?.targets?.pi?.native);
    const liveWatch = piNative.liveWatch;
    const showExtensionStatuses = piNative.showExtensionStatuses;

    const warnings = [];
    const errors = [];

    if (inspection.competingExtensions.length > 0) {
      warnings.push(
        msg("pi.warn.footerCollision", { extensions: inspection.competingExtensions.join(", ") })
      );
    }
    if (inspection.externalOwnFile) {
      warnings.push(msg("pi.warn.userWrittenReplaced", { file: PI_EXTENSION_FILENAME }));
    }

    const nextRawText = buildPiExtensionSource({
      specPath: paths.specPath,
      liveWatch,
    });
    const beforeText = inspection.rawText ?? "";
    const diffLines = computeUnifiedDiffLines(beforeText, nextRawText);

    return {
      target: PI_TARGET.id,
      targetLabel: PI_TARGET.fullName,
      canConfirm: errors.length === 0,
      warnings,
      errors,
      inspection,
      configPath: inspection.configPath,
      specPath: paths.specPath,
      runtimePath: null,
      runtimeName: null,
      liveWatch,
      showExtensionStatuses,
      competingExtensions: [...inspection.competingExtensions],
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
      skipUnchangedTargetWrite: true,
      writeOptions: null,
    });
  },

  canReset(inspection, _hasOriginalBackup = false) {
    return Boolean(
      inspection &&
        inspection.adoptionState !== "error" &&
        inspection.existed &&
        inspection.managedInstalled
    );
  },

  async planReset(ports, _options = {}) {
    const inspection = await this.inspect(ports);
    const errors = [];
    const warnings = [];

    if (!inspection.existed) {
      errors.push(msg("pi.error.notInstalled", { path: inspection.configPath }));
    } else if (!inspection.managedInstalled) {
      errors.push(msg("pi.error.refuseDeleteUnmarked", { path: inspection.configPath }));
    }

    return {
      target: PI_TARGET.id,
      targetLabel: PI_TARGET.fullName,
      canConfirm: errors.length === 0 && this.canReset(inspection),
      errors,
      warnings,
      inspection,
      configPath: inspection.configPath,
      expectedRawText: inspection.rawText ?? null,
      nextRawText: "",
      diffLines: computeUnifiedDiffLines(inspection.rawText ?? "", ""),
    };
  },

  async reset(ports, plan) {
    if (!plan || !plan.canConfirm) {
      throw messageError(plan?.errors, msg("error.nothingToReset"));
    }
    await assertCasMatches(ports, plan.configPath, plan.expectedRawText);
    if (!ports.unlink) {
      throw new Error("Host unlink port is unavailable; cannot remove managed Pi extension.");
    }
    await ports.unlink(plan.configPath);
    return {
      target: "pi",
      inspection: await this.inspect(ports),
    };
  },

  extractBackupFragment(inspection) {
    if (!inspection) return null;
    return {
      existed: Boolean(inspection.existed),
      managedInstalled: Boolean(inspection.managedInstalled),
      externalOwnFile: Boolean(inspection.externalOwnFile),
    };
  },

  validateRestoreDelete(currentRaw, configPath) {
    if (!hasManagedMarker(currentRaw)) {
      return {
        ok: false,
        error: msg("pi.error.refuseDeleteUnmarked", { path: configPath }),
      };
    }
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
      const check = this.validateRestoreDelete(currentRaw, configPath);
      if (!check.ok) {
        errors.push(check.error);
        return { action: "noop", nextRawText: currentRaw ?? "", warnings, errors };
      }
      return { action: "delete", nextRawText: "", warnings, errors };
    }

    return { action: "write", nextRawText: backup.content ?? "", warnings, errors };
  },
};
