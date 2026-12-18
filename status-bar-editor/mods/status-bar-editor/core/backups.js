// GPUI-free Automatic Target Backups, Named Snapshots & CAS-Safe Restore engine (ADR 0003).
// Uses only injected HostPorts (readTextFile, writeTextFile, readdir, mkdir, unlink, now)
// so every path works inside Herdr's constrained fs/promises runtime and node --test.

import { cloneSpec, normalizeSpec } from "./schema.js";
import { TARGET_DEFINITIONS } from "./capabilities.js";
import { sanitizeHostSlug } from "./machines.js";
import { dirnameOf, editorDataPaths, makeCasError } from "./host-scripts.js";
import {
  computeUnifiedDiffLines,
  messageError,
  writeTargetConfigAtomic,
} from "./adapters/shared.js";
import { getAdapter } from "./adapters/index.js";
import { msg } from "./i18n.js";

const BACKUP_SCHEMA_VERSION = 1;
export const MAX_PRE_APPLY_BACKUPS = 20;
export const TARGET_IDS = Object.freeze(TARGET_DEFINITIONS.map((def) => def.id));

const VALID_TARGET_SET = new Set(TARGET_IDS);
const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,95}$/;

let monotonicSeq = 0;

function nextSeq() {
  monotonicSeq = (monotonicSeq + 1) % 10000;
  return monotonicSeq;
}

function nowMs(ports) {
  return typeof ports?.now === "function" ? ports.now() : Date.now();
}

function assertValidTarget(target) {
  if (!VALID_TARGET_SET.has(target)) {
    throw new Error(`Unsupported backup target "${target}".`);
  }
}

function assertSafeSnapshotId(id) {
  if (typeof id !== "string" || !SAFE_ID_RE.test(id)) {
    throw new Error(`Invalid snapshot id "${id}".`);
  }
}

async function writeEditorJson(ports, filePath, payload) {
  const dir = dirnameOf(filePath);
  if (dir && dir !== "." && ports.mkdir) {
    await ports.mkdir(dir, { recursive: true });
  }
  const current = await ports.readTextFile(filePath);
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  if (current === text) return;
  await ports.writeTextFile(filePath, text, current ?? null);
}

async function listJsonFiles(ports, dirPath) {
  if (!ports?.readdir) return [];
  let entries;
  try {
    entries = await ports.readdir(dirPath);
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  return entries
    .map((entry) => (typeof entry === "string" ? entry : entry?.name))
    .filter((name) => typeof name === "string" && name.endsWith(".json") && !name.startsWith("."))
    .sort((a, b) => a.localeCompare(b));
}

function resolveHostSlug(options = null) {
  if (typeof options === "string") return sanitizeHostSlug(options);
  if (options && typeof options === "object") {
    return sanitizeHostSlug(options.hostSlug ?? options.backupSubdir ?? null);
  }
  return null;
}

function backupPaths(appHome, target, options = null) {
  assertValidTarget(target);
  const { rootDir, backupsDir: localBackupsDir } = editorDataPaths(appHome);
  const hostSlug = resolveHostSlug(options);
  const backupsDir = hostSlug ? `${rootDir}/hosts/${hostSlug}/backups` : localBackupsDir;
  const targetDir = `${backupsDir}/${target}`;
  return {
    hostSlug,
    backupsDir,
    targetDir,
    originalPath: `${targetDir}/original.json`,
    historyDir: `${targetDir}/history`,
  };
}

function snapshotPaths(appHome, id = null) {
  const { snapshotsDir } = editorDataPaths(appHome);
  const out = {
    snapshotsDir,
    indexPath: `${snapshotsDir}/index.json`,
    snapshotPath: null,
  };
  if (id !== null && id !== undefined) {
    assertSafeSnapshotId(id);
    out.snapshotPath = `${snapshotsDir}/${id}.json`;
  }
  return out;
}

function extractPriorFragment(target, inspection, adapter = null) {
  if (!inspection) return null;
  const resolved = adapter || getAdapter(target);
  if (resolved && typeof resolved.extractBackupFragment === "function") {
    return resolved.extractBackupFragment(inspection);
  }
  return null;
}

function normalizeBackupRecord(raw, fallbackTarget = null) {
  if (!raw || typeof raw !== "object") return null;
  const target = raw.target || fallbackTarget;
  if (!VALID_TARGET_SET.has(target)) return null;
  const existed = Boolean(raw.existed);
  const rawContent = raw.content !== undefined ? raw.content : raw.rawContent;
  const content = existed && typeof rawContent === "string" ? rawContent : null;
  const configPath = typeof raw.path === "string" && raw.path ? raw.path : (raw.configPath || "");
  return {
    version: Number(raw.version) || BACKUP_SCHEMA_VERSION,
    kind: raw.kind === "original" ? "original" : "pre-apply",
    id: typeof raw.id === "string" ? raw.id : null,
    target,
    path: configPath,
    configPath,
    existed,
    content,
    rawContent: content,
    fragment: raw.fragment ?? null,
    adoptionState: typeof raw.adoptionState === "string" ? raw.adoptionState : "default",
    capturedAt: typeof raw.capturedAt === "string" ? raw.capturedAt : "",
    reason: typeof raw.reason === "string" ? raw.reason : null,
  };
}

async function readOriginalBackup(ports, target, options = null) {
  assertValidTarget(target);
  const { originalPath } = backupPaths(ports.appHome(), target, options);
  const raw = await ports.readTextFile(originalPath);
  if (!raw || !raw.trim()) return null;
  try {
    return normalizeBackupRecord(JSON.parse(raw), target);
  } catch {
    return null;
  }
}

async function listPreApplyBackups(ports, target, options = null) {
  assertValidTarget(target);
  const { historyDir } = backupPaths(ports.appHome(), target, options);
  const files = await listJsonFiles(ports, historyDir);
  const records = [];
  // Iterate newest-first (lexicographically highest padded-ms filename first)
  for (let i = files.length - 1; i >= 0; i -= 1) {
    const filePath = `${historyDir}/${files[i]}`;
    const raw = await ports.readTextFile(filePath);
    if (!raw || !raw.trim()) continue;
    try {
      const rec = normalizeBackupRecord(JSON.parse(raw), target);
      if (rec) {
        records.push({ ...rec, filename: files[i], filePath });
      }
    } catch {
      // Skip corrupt history entry without breaking recovery
    }
  }
  return records;
}

async function getLatestPreApplyBackup(ports, target, options = null) {
  const list = await listPreApplyBackups(ports, target, options);
  return list[0] ?? null;
}

async function prunePreApplyBackups(ports, target, maxEntries = MAX_PRE_APPLY_BACKUPS, options = null) {
  assertValidTarget(target);
  const cap = Math.max(1, Math.floor(Number(maxEntries) || MAX_PRE_APPLY_BACKUPS));
  const { historyDir } = backupPaths(ports.appHome(), target, options);
  const files = await listJsonFiles(ports, historyDir);
  if (files.length <= cap) {
    return { kept: files.length, removed: 0 };
  }
  const toRemove = files.slice(0, files.length - cap);
  for (const name of toRemove) {
    if (ports.unlink) {
      await ports.unlink(`${historyDir}/${name}`);
    }
  }
  return { kept: files.length - toRemove.length, removed: toRemove.length };
}

async function captureBackupsBeforeWrite(
  ports,
  { target, plan, reason = "apply", hostSlug = null, backupSubdir = null, storagePorts = null, adapter = null } = {}
) {
  assertValidTarget(target);
  if (!plan || !plan.configPath) {
    throw new Error(`Cannot capture backup for "${target}": missing plan.configPath.`);
  }

  // Enforce CAS against the target host before writing any backup so an aborted concurrent Apply
  // never pollutes local original.json or history/
  const currentRaw = await ports.readTextFile(plan.configPath);
  if ((currentRaw ?? null) !== (plan.expectedRawText ?? null)) {
    throw makeCasError(plan.configPath);
  }

  const backupPorts = storagePorts || ports;
  const slugOpts = { hostSlug: hostSlug ?? backupSubdir ?? null };
  const tsMs = typeof backupPorts?.now === "function" ? backupPorts.now() : nowMs(ports);
  const seq = nextSeq();
  const capturedAt = new Date(tsMs).toISOString();
  const existed = currentRaw !== null && currentRaw !== undefined;
  const content = existed ? currentRaw : null;
  const fragment = extractPriorFragment(target, plan.inspection, adapter);
  const adoptionState = plan.inspection?.adoptionState || (existed ? "external" : "default");

  const paths = backupPaths(backupPorts.appHome(), target, slugOpts);
  if (backupPorts.mkdir) {
    await backupPorts.mkdir(paths.historyDir, { recursive: true });
  }

  // 1. Immutable Original Backup: create ONLY once on first takeover; never overwrite.
  let originalCreated = false;
  const existingOriginal = await backupPorts.readTextFile(paths.originalPath);
  if (existingOriginal === null || existingOriginal === undefined) {
    const originalRecord = {
      version: BACKUP_SCHEMA_VERSION,
      kind: "original",
      target,
      path: plan.configPath,
      configPath: plan.configPath,
      existed,
      content,
      rawContent: content,
      fragment,
      adoptionState,
      capturedAt,
    };
    await backupPorts.writeTextFile(paths.originalPath, `${JSON.stringify(originalRecord, null, 2)}\n`, null);
    originalCreated = true;
  }

  // 2. Rolling Pre-Apply Backup: always append with monotonic padded filename, then prune to cap (20).
  const paddedMs = String(Math.max(0, Math.floor(tsMs))).padStart(15, "0");
  const paddedSeq = String(seq).padStart(4, "0");
  const historyId = `${paddedMs}-${paddedSeq}`;
  const preApplyPath = `${paths.historyDir}/${historyId}.json`;
  const preApplyRecord = {
    version: BACKUP_SCHEMA_VERSION,
    kind: "pre-apply",
    id: historyId,
    target,
    path: plan.configPath,
    configPath: plan.configPath,
    existed,
    content,
    rawContent: content,
    fragment,
    adoptionState,
    capturedAt,
    reason,
  };
  await backupPorts.writeTextFile(preApplyPath, `${JSON.stringify(preApplyRecord, null, 2)}\n`, null);

  const pruneResult = await prunePreApplyBackups(backupPorts, target, MAX_PRE_APPLY_BACKUPS, slugOpts);

  return {
    target,
    hostSlug: paths.hostSlug,
    originalCreated,
    originalPath: paths.originalPath,
    preApplyPath,
    historyId,
    historyCount: pruneResult.kept,
    prunedCount: pruneResult.removed,
    capturedAt,
  };
}

async function getTargetBackupSummary(ports, target, options = null) {
  assertValidTarget(target);
  const [original, history] = await Promise.all([
    readOriginalBackup(ports, target, options),
    listPreApplyBackups(ports, target, options),
  ]);
  return {
    target,
    hasOriginal: Boolean(original),
    original,
    preApplyCount: history.length,
    latestPreApply: history[0] ?? null,
  };
}

async function getAllBackupSummaries(ports, options = null) {
  const summaries = {};
  for (const target of TARGET_IDS) {
    summaries[target] = await getTargetBackupSummary(ports, target, options);
  }
  return summaries;
}

export function createBackupStore(storagePorts, { hostSlug = null, backupSubdir = null } = {}) {
  const resolvedSlug = resolveHostSlug(hostSlug ?? backupSubdir);
  const slugOpts = { hostSlug: resolvedSlug };
  const store = {
    hostSlug: resolvedSlug,
    forHost: (nextHostSlug) => createBackupStore(storagePorts, { hostSlug: nextHostSlug }),
    backupPaths: (target) => backupPaths(storagePorts.appHome(), target, slugOpts),
    readOriginalBackup: (target) => readOriginalBackup(storagePorts, target, slugOpts),
    listPreApplyBackups: (target) => listPreApplyBackups(storagePorts, target, slugOpts),
    getLatestPreApplyBackup: (target) => getLatestPreApplyBackup(storagePorts, target, slugOpts),
    prunePreApplyBackups: (target, maxEntries = MAX_PRE_APPLY_BACKUPS) =>
      prunePreApplyBackups(storagePorts, target, maxEntries, slugOpts),
    captureBackupsBeforeWrite: (targetPorts, info = {}) =>
      captureBackupsBeforeWrite(targetPorts, { ...info, storagePorts, hostSlug: resolvedSlug }),
    getTargetBackupSummary: (target) => getTargetBackupSummary(storagePorts, target, slugOpts),
    getAllBackupSummaries: () => getAllBackupSummaries(storagePorts, slugOpts),
    planRestoreAllOriginals: (targetPorts, adapters) =>
      planRestoreAllOriginals(targetPorts, adapters, { backupStore: store }),
    listSnapshots: () => listSnapshots(storagePorts),
    saveSnapshot: (opts) => saveSnapshot(storagePorts, opts),
    loadSnapshot: (id) => loadSnapshot(storagePorts, id),
    deleteSnapshot: (id) => deleteSnapshot(storagePorts, id),
  };
  return store;
}

// Structured counts behind a Snapshot summary, so the view can localize it (ADR 0006).
function summarizeSpecStats(spec) {
  const normalized = normalizeSpec(spec);
  const rows = normalized.shared?.rows || [];
  let enabledSegs = 0;
  for (const row of rows) {
    for (const seg of [...(row.left || []), ...(row.right || [])]) {
      if (seg.enabled !== false) enabledSegs += 1;
    }
  }
  const codexCount = Array.isArray(normalized.targets?.codex?.items)
    ? normalized.targets.codex.items.length
    : 0;
  return { rows: rows.length, segments: enabledSegs, codexItems: codexCount };
}

function normalizeSnapshotStats(raw) {
  if (!raw || typeof raw !== "object") return null;
  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  const stats = { rows: count(raw.rows), segments: count(raw.segments), codexItems: count(raw.codexItems) };
  return Object.values(stats).every((v) => v !== null) ? stats : null;
}

// English summary persisted alongside `stats` for older readers and logs.
function summarizeSpec(spec) {
  const { rows, segments, codexItems } = summarizeSpecStats(spec);
  const rowLabel = rows === 1 ? "1 row" : `${rows} rows`;
  const segLabel = segments === 1 ? "1 seg" : `${segments} segs`;
  return `${rowLabel} · ${segLabel} · Codex ${codexItems} items`;
}

function slugifyName(name) {
  const slug = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return slug || "snapshot";
}

function toSnapshotMeta(record) {
  return {
    id: record.id,
    name: record.name,
    note: record.note || "",
    summary: record.summary || summarizeSpec(record.spec),
    stats: normalizeSnapshotStats(record.stats) || (record.spec ? summarizeSpecStats(record.spec) : null),
    createdAt: record.createdAt || "",
  };
}

async function readSnapshotIndex(ports) {
  const { indexPath } = snapshotPaths(ports.appHome());
  const raw = await ports.readTextFile(indexPath);
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.snapshots) ? parsed.snapshots : null;
    if (!items) return null;
    return items.filter((item) => item && typeof item.id === "string" && SAFE_ID_RE.test(item.id));
  } catch {
    return null;
  }
}

async function writeSnapshotIndex(ports, items) {
  const { indexPath } = snapshotPaths(ports.appHome());
  await writeEditorJson(ports, indexPath, {
    version: BACKUP_SCHEMA_VERSION,
    snapshots: items.map((item) => ({
      id: item.id,
      name: item.name,
      note: item.note || "",
      summary: item.summary || "",
      ...(normalizeSnapshotStats(item.stats) ? { stats: normalizeSnapshotStats(item.stats) } : {}),
      createdAt: item.createdAt || "",
    })),
  });
}

async function listSnapshots(ports) {
  const { snapshotsDir } = snapshotPaths(ports.appHome());
  const files = (await listJsonFiles(ports, snapshotsDir)).filter((name) => name !== "index.json");
  const existingIds = new Set(files.map((f) => f.slice(0, -5)));

  const indexed = await readSnapshotIndex(ports);
  const byId = new Map();

  if (indexed) {
    for (const item of indexed) {
      if (existingIds.has(item.id)) {
        byId.set(item.id, {
          id: item.id,
          name: String(item.name || item.id),
          note: String(item.note || ""),
          summary: String(item.summary || ""),
          stats: normalizeSnapshotStats(item.stats),
          createdAt: String(item.createdAt || ""),
        });
      }
    }
  }

  // Reconcile any snapshot files missing from index.json
  for (const id of existingIds) {
    if (byId.has(id)) continue;
    const loaded = await loadSnapshot(ports, id);
    if (loaded) {
      byId.set(id, toSnapshotMeta(loaded));
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    const timeCmp = String(b.createdAt).localeCompare(String(a.createdAt));
    if (timeCmp !== 0) return timeCmp;
    return String(b.id).localeCompare(String(a.id));
  });
}

async function saveSnapshot(ports, { name, note = "", spec } = {}) {
  const trimmedName = String(name ?? "").trim();
  if (!trimmedName) {
    throw messageError(msg("snapshots.error.nameRequired"));
  }
  const trimmedNote = String(note ?? "").trim();
  const tsMs = nowMs(ports);
  const seq = nextSeq();
  const createdAt = new Date(tsMs).toISOString();
  const paddedMs = String(Math.max(0, Math.floor(tsMs))).padStart(15, "0");
  const paddedSeq = String(seq).padStart(4, "0");
  const id = `snap-${paddedMs}-${paddedSeq}-${slugifyName(trimmedName)}`;
  assertSafeSnapshotId(id);

  const normalizedSpec = normalizeSpec(cloneSpec(spec), createdAt);
  const summary = summarizeSpec(normalizedSpec);
  const record = {
    version: BACKUP_SCHEMA_VERSION,
    id,
    name: trimmedName,
    note: trimmedNote,
    summary,
    stats: summarizeSpecStats(normalizedSpec),
    createdAt,
    spec: normalizedSpec,
  };

  const { snapshotsDir, snapshotPath } = snapshotPaths(ports.appHome(), id);
  if (ports.mkdir) {
    await ports.mkdir(snapshotsDir, { recursive: true });
  }
  await ports.writeTextFile(snapshotPath, `${JSON.stringify(record, null, 2)}\n`, null);

  const existing = await listSnapshots(ports);
  const nextList = [toSnapshotMeta(record), ...existing.filter((item) => item.id !== id)];
  await writeSnapshotIndex(ports, nextList);

  return record;
}

async function loadSnapshot(ports, snapshotId) {
  if (typeof snapshotId !== "string" || !SAFE_ID_RE.test(snapshotId)) {
    return null;
  }
  const { snapshotPath } = snapshotPaths(ports.appHome(), snapshotId);
  const raw = await ports.readTextFile(snapshotPath);
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !parsed.spec) return null;
    const spec = normalizeSpec(parsed.spec, parsed.createdAt || undefined);
    return {
      version: Number(parsed.version) || BACKUP_SCHEMA_VERSION,
      id: parsed.id || snapshotId,
      name: String(parsed.name || snapshotId),
      note: String(parsed.note || ""),
      summary: String(parsed.summary || summarizeSpec(spec)),
      stats: summarizeSpecStats(spec),
      createdAt: String(parsed.createdAt || ""),
      spec,
    };
  } catch {
    return null;
  }
}

async function deleteSnapshot(ports, snapshotId) {
  assertSafeSnapshotId(snapshotId);
  const { snapshotPath } = snapshotPaths(ports.appHome(), snapshotId);
  const existed = (await ports.readTextFile(snapshotPath)) !== null;
  if (existed && ports.unlink) {
    await ports.unlink(snapshotPath);
  }
  const remaining = (await listSnapshots(ports)).filter((item) => item.id !== snapshotId);
  await writeSnapshotIndex(ports, remaining);
  return { deleted: existed, id: snapshotId };
}

export async function planRestoreFromBackup(ports, adapter, backup, { mode = "restore-original" } = {}) {
  if (!adapter) {
    throw new Error("Target adapter is required to plan restore.");
  }
  const target = adapter.id;
  const targetLabel = adapter.fullName || adapter.label || target;
  const inspection = await adapter.inspect(ports);
  const configPath = adapter.configPath(ports);
  const currentRaw = inspection.rawText ?? null;
  const warnings = [];
  const errors = [];

  if (!backup) {
    errors.push(
      mode === "undo"
        ? msg("backup.error.noPreApply", { target: targetLabel })
        : msg("backup.error.noOriginal", { target: targetLabel })
    );
    return {
      mode,
      target,
      targetLabel,
      canConfirm: false,
      action: "noop",
      warnings,
      errors,
      inspection,
      backup: null,
      configPath,
      expectedRawText: currentRaw,
      beforeText: currentRaw ?? "",
      nextRawText: currentRaw ?? "",
      diffLines: [{ kind: "meta", text: "(no backup available)" }],
      files: [],
    };
  }

  if (typeof adapter.mergeBackupRestore !== "function") {
    throw new Error(`Target adapter "${target}" does not implement mergeBackupRestore().`);
  }

  const merged = adapter.mergeBackupRestore(inspection, backup);
  let action = merged?.action || "noop";
  const nextRawText = merged?.nextRawText ?? "";
  if (Array.isArray(merged?.warnings) && merged.warnings.length) {
    warnings.push(...merged.warnings);
  }
  if (Array.isArray(merged?.errors) && merged.errors.length) {
    errors.push(...merged.errors);
  }

  if (errors.length === 0 && action === "write" && inspection.existed && nextRawText === currentRaw) {
    action = "noop";
    errors.push(msg("backup.error.alreadyMatches", { target: targetLabel }));
  }

  const beforeText = currentRaw ?? "";
  const diffLines = computeUnifiedDiffLines(beforeText, nextRawText);
  const files =
    action === "noop"
      ? []
      : [
          {
            role: "target-config",
            path: configPath,
            action: action === "delete" ? "delete" : "restore",
          },
        ];

  return {
    mode,
    target,
    targetLabel,
    canConfirm: errors.length === 0 && action !== "noop",
    action,
    warnings,
    errors,
    inspection,
    backup,
    configPath,
    expectedRawText: currentRaw,
    beforeText,
    nextRawText,
    diffLines,
    files,
  };
}

export async function executeRestorePlan(ports, adapter, plan) {
  if (!plan || !plan.canConfirm) {
    throw messageError(plan?.errors, msg("error.restoreNotConfirmable"));
  }

  const currentRaw = await ports.readTextFile(plan.configPath);
  if ((currentRaw ?? null) !== (plan.expectedRawText ?? null)) {
    throw makeCasError(plan.configPath);
  }

  if (plan.action === "delete") {
    if (typeof adapter.validateRestoreDelete === "function") {
      const check = adapter.validateRestoreDelete(currentRaw, plan.configPath);
      if (check && check.ok === false) {
        throw messageError(check.error, msg("error.refuseDelete", { path: plan.configPath }));
      }
    }
    if (!ports.unlink) {
      throw new Error(`Host unlink port is unavailable; cannot remove ${plan.configPath}.`);
    }
    await ports.unlink(plan.configPath);
  } else if (plan.action === "write") {
    await writeTargetConfigAtomic(ports, {
      configPath: plan.configPath,
      nextRawText: plan.nextRawText,
      expectedRawText: plan.expectedRawText,
      writeOptions: adapter.writeOptions || null,
    });
  }

  return {
    target: adapter.id,
    targetLabel: plan.targetLabel,
    action: plan.action,
    configPath: plan.configPath,
    inspection: await adapter.inspect(ports),
  };
}

async function planRestoreAllOriginals(ports, adapters, options = null) {
  const actionablePlans = [];
  const skippedTargets = [];
  const warnings = [];
  const errors = [];
  const files = [];
  const diffLines = [];
  const backupStore =
    options?.backupStore ||
    createBackupStore(options?.storagePorts || ports, typeof options === "string" ? { hostSlug: options } : options || {});

  for (const adapter of adapters) {
    const original = await backupStore.readOriginalBackup(adapter.id);
    if (!original) {
      skippedTargets.push({
        target: adapter.id,
        targetLabel: adapter.fullName || adapter.label || adapter.id,
        reason: msg("backup.skip.noOriginal"),
      });
      continue;
    }

    const plan = await planRestoreFromBackup(ports, adapter, original, { mode: "restore-original" });
    if (plan.warnings.length) {
      for (const w of plan.warnings) warnings.push(msg("common.targetPrefixed", { target: plan.targetLabel, text: w }));
    }
    if (plan.canConfirm) {
      actionablePlans.push(plan);
      files.push(...plan.files.map((f) => ({ ...f, target: plan.target, targetLabel: plan.targetLabel })));
      diffLines.push({ kind: "meta", text: `=== ${plan.targetLabel} (${plan.configPath}) [${plan.action.toUpperCase()}] ===` });
      diffLines.push(...plan.diffLines);
    } else {
      skippedTargets.push({
        target: adapter.id,
        targetLabel: plan.targetLabel,
        reason: plan.errors.length ? msg("common.list", { items: plan.errors }) : msg("backup.skip.alreadyMatches"),
      });
    }
  }

  if (actionablePlans.length === 0) {
    errors.push(msg("backup.error.nothingPending"));
  }

  return {
    mode: "restore-all",
    targetLabel: "All Backed-Up Targets",
    canConfirm: actionablePlans.length > 0,
    actionablePlans,
    skippedTargets,
    warnings,
    errors,
    files,
    diffLines: diffLines.length ? diffLines : [{ kind: "meta", text: "(no pending restore changes)" }],
    configPath: `${actionablePlans.length} target(s)`,
    summaryCount: actionablePlans.length,
  };
}

export async function executeRestoreAllOriginals(ports, adapters, multiPlan) {
  if (!multiPlan || !Array.isArray(multiPlan.actionablePlans) || multiPlan.actionablePlans.length === 0) {
    throw messageError(multiPlan?.errors, msg("backup.error.noneToRestore"));
  }

  const adapterMap = new Map(adapters.map((a) => [a.id, a]));
  const outcomes = [];

  for (const plan of multiPlan.actionablePlans) {
    const adapter = adapterMap.get(plan.target);
    if (!adapter) {
      outcomes.push({
        target: plan.target,
        targetLabel: plan.targetLabel,
        configPath: plan.configPath,
        ok: false,
        casConflict: false,
        action: plan.action,
        error: msg("error.noAdapter", { target: plan.target }),
        inspection: null,
      });
      continue;
    }

    try {
      const result = await executeRestorePlan(ports, adapter, plan);
      outcomes.push({
        target: plan.target,
        targetLabel: plan.targetLabel,
        configPath: plan.configPath,
        ok: true,
        casConflict: false,
        action: result.action,
        error: null,
        inspection: result.inspection,
      });
    } catch (err) {
      const casConflict = err?.code === "CAS_CONFLICT";
      let latestInspection = null;
      try {
        latestInspection = await adapter.inspect(ports);
      } catch {
        latestInspection = null;
      }
      outcomes.push({
        target: plan.target,
        targetLabel: plan.targetLabel,
        configPath: plan.configPath,
        ok: false,
        casConflict,
        action: plan.action,
        error: casConflict
          ? `CAS conflict: ${plan.configPath} changed on disk before restore.`
          : (err?.message || String(err)),
        inspection: latestInspection,
      });
    }
  }

  const succeededCount = outcomes.filter((o) => o.ok).length;
  const failedCount = outcomes.length - succeededCount;

  return {
    ok: failedCount === 0,
    partialFailure: succeededCount > 0 && failedCount > 0,
    succeededCount,
    failedCount,
    outcomes,
  };
}
