// Pure GPUI-free owner of one-click herdr-accounts installation and update on
// the local host and on connected remote Machines. Never runs on its own:
// only the Install / Update buttons call it. The acquisition ladder mirrors
// agy-auto-resume's installer (source checkout -> published release ->
// `gh` source archive), copied here because pieces stay self-contained.
// herdr-accounts ships for macOS and Linux only, so there is no Windows shell.

import { EXPECTED_CLI_VERSION, INSTALL_COMMAND, RELEASE_TAG_PREFIX, REMOTE_INSTALL_COMMAND, REPO_SLUG } from "./contract.js";
import { compareSemver } from "./cli-version.js";
import { msg } from "./i18n.js";
import {
  CONTROL_EXEC_TIMEOUT_MS,
  DEFAULT_EXEC_TIMEOUT_MS,
  INSTALL_EXEC_TIMEOUT_MS,
  createPosixShell,
} from "./installer-posix.js";

const RELEASES_PER_PAGE = 100;
const MAX_RELEASE_PAGES = 20;
const SOURCE_REF = "main";

function escapeRe(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const RELEASE_TAG_RE = new RegExp(`^${escapeRe(RELEASE_TAG_PREFIX)}(\\d+\\.\\d+\\.\\d+)$`);

export function releaseTagFor(version) {
  return `${RELEASE_TAG_PREFIX}${String(version).replace(/^v/, "")}`;
}

export function isNativeWindowsHost({ platform, wsl } = {}) {
  const normPlatform = typeof platform === "string" ? platform.trim().toLowerCase() : "";
  const hasWsl = typeof wsl === "string" ? wsl.trim().length > 0 : Boolean(wsl);
  return normPlatform === "windows" && !hasWsl;
}

// --- Helpers -------------------------------------------------------------------

export async function safeExec(exec, cmd, args, opts = {}) {
  try {
    const res = await exec(cmd, args, opts);
    const code = typeof res?.code === "number" ? res.code : 0;
    return {
      ok: code === 0,
      code,
      stdout: typeof res?.stdout === "string" ? res.stdout : "",
      stderr: typeof res?.stderr === "string" ? res.stderr : "",
      error: code === 0 ? "" : (res?.stderr || res?.stdout || `exit code ${code}`).trim(),
    };
  } catch (err) {
    return { ok: false, code: -1, stdout: "", stderr: "", error: String(err?.message ?? err ?? "exec failed").trim() };
  }
}

export function findChecksumForAsset(sumsText, assetName) {
  const cleanAsset = String(assetName ?? "").trim();
  if (!cleanAsset) return null;
  for (const rawLine of String(sumsText ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?\.?\/?(.+)$/.exec(line);
    if (match && match[2].trim() === cleanAsset) return match[1].toLowerCase();
  }
  return null;
}

function parseStableReleasePage(releasesJsonText) {
  let list;
  try {
    list = JSON.parse(String(releasesJsonText ?? ""));
  } catch {
    return { ok: false, count: 0, tags: [] };
  }
  if (!Array.isArray(list)) return { ok: false, count: 0, tags: [] };
  const tags = [];
  for (const rel of list) {
    if (!rel || rel.draft || rel.prerelease) continue;
    const tag = typeof rel.tag_name === "string" ? rel.tag_name.trim() : "";
    if (RELEASE_TAG_RE.test(tag)) tags.push(tag);
  }
  return { ok: true, count: list.length, tags };
}

function pickNewestStableTag(tags) {
  let bestTag = null;
  let bestVer = null;
  for (const tag of tags) {
    const m = RELEASE_TAG_RE.exec(tag);
    if (!m) continue;
    if (!bestVer || (compareSemver(m[1], bestVer) ?? 0) > 0) {
      bestVer = m[1];
      bestTag = tag;
    }
  }
  return bestTag;
}

function isAuthOrNotFoundError(errText) {
  return /\b(401|403|404)\b|not\s+found|forbidden|unauthorized/i.test(String(errText ?? ""));
}

async function readSavedSourceDir(readTextFile, appHome) {
  if (typeof readTextFile !== "function" || !appHome) return "";
  const cleanAppHome = String(appHome).trim().replace(/[\\/]+$/, "");
  if (!cleanAppHome) return "";
  try {
    const raw = await readTextFile(`${cleanAppHome}/data/herdr-works/account-manager/source.json`);
    if (!raw) return "";
    const parsed = JSON.parse(raw);
    return typeof parsed?.sourceDir === "string" ? parsed.sourceDir.trim() : "";
  } catch {
    return "";
  }
}

async function resolveLocalSourceOpts(props, readTextFile, appHome) {
  const propsSourceDir = typeof props?.sourceDir === "string" ? props.sourceDir.trim() : "";
  const savedSourceDir = await readSavedSourceDir(readTextFile, appHome);
  return { appHome: String(appHome || ""), savedSourceDir, explicitDirs: propsSourceDir ? [propsSourceDir] : [] };
}

export function releaseAssetFor(target) {
  return `herdr-accounts-${target.os}-${target.arch}`;
}

function createStageName() {
  return `.herdr-accounts.stage.${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function noteIdentity(note) {
  if (typeof note === "string") return `s:${note}`;
  if (note && typeof note === "object" && typeof note.key === "string") {
    const entries = Object.entries(note.params ?? {}).sort(([a], [b]) => a.localeCompare(b));
    return `m:${note.key}:${JSON.stringify(entries)}`;
  }
  return JSON.stringify(note);
}

function dedupeNotes(notes) {
  const seen = new Set();
  const out = [];
  for (const note of notes) {
    if (!note) continue;
    const id = noteIdentity(note);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(note);
  }
  return out;
}

function createShellContext(shell, exec) {
  const cache = new Map();
  const cachedTool = async (name) => {
    if (cache.has(name)) return cache.get(name);
    const found = await shell.findTool(name);
    const clean = typeof found === "string" ? found.trim() : "";
    cache.set(name, clean);
    return clean;
  };
  return {
    shell,
    exec,
    getGo: () => cachedTool("go"),
    getHc: () => cachedTool("hc"),
    async getAuthedGh() {
      if (cache.has("authed_gh")) return cache.get("authed_gh");
      const ghBin = await cachedTool("gh");
      let result = "";
      if (ghBin) {
        const authRes = await safeExec(exec, ghBin, ["auth", "status"], shell.execOpts(DEFAULT_EXEC_TIMEOUT_MS));
        result = authRes.ok ? ghBin : "";
      }
      cache.set("authed_gh", result);
      return result;
    },
  };
}

// --- GitHub release acquisition ------------------------------------------------

// Pages through the release list. `listed` says whether the list itself was
// readable, so a missing release can be told apart from an unreachable repo.
async function fetchNewestStableReleaseTag(fetchPage) {
  const allTags = [];
  let listed = false;
  let listError = "";
  for (let page = 1; page <= MAX_RELEASE_PAGES; page += 1) {
    const res = await fetchPage(page);
    if (!res.ok) {
      if (page === 1) listError = res.error;
      break;
    }
    const parsed = parseStableReleasePage(res.stdout);
    if (!parsed.ok) break;
    listed = true;
    allTags.push(...parsed.tags);
    if (parsed.count < RELEASES_PER_PAGE) break;
  }
  return { tag: pickNewestStableTag(allTags), listed, listError };
}

async function tryReleaseChannel({ exactTag, tryTag, fetchPage }) {
  const exactRes = await tryTag(exactTag);
  if (exactRes.ok) return { ok: true, error: "", listed: true, newest: exactTag };
  let lastErr = exactRes.error;
  const newest = await fetchNewestStableReleaseTag(fetchPage);
  if (newest.tag && newest.tag !== exactTag) {
    const newestRes = await tryTag(newest.tag);
    if (newestRes.ok) return { ok: true, error: "", listed: true, newest: newest.tag };
    lastErr = newestRes.error;
  }
  return { ok: false, error: lastErr, listed: newest.listed, newest: newest.tag, listError: newest.listError };
}

// The explicit "nothing is published" message: names the tag and workflow so
// the reader knows exactly what to publish, or why the list was unreadable.
export function describeMissingRelease({ repo, version, listed, newest }) {
  const tag = releaseTagFor(version);
  if (listed && !newest) {
    return msg("install.noReleasePublished", { repo, tag });
  }
  if (listed) return msg("install.releaseDownloadFailed", { newest, repo });
  return msg("install.releasesUnreadable", { repo });
}

async function acquireFromGithubRelease({ ctx, target, version, repo, tmpDir, tmpBin }) {
  const { shell, exec } = ctx;
  const asset = releaseAssetFor(target);
  const dlDir = shell.joinPath(tmpDir, "release");
  await shell.makeDir(dlDir);

  const exactTag = releaseTagFor(version);
  const sumsPath = shell.joinPath(dlDir, "SHA256SUMS");
  const assetPath = shell.joinPath(dlDir, asset);

  const httpAttempt = await tryReleaseChannel({
    exactTag,
    tryTag: async (tag) => {
      const base = `https://github.com/${repo}/releases/download/${tag}`;
      const sumsRes = await shell.downloadFile(`${base}/SHA256SUMS`, sumsPath, CONTROL_EXEC_TIMEOUT_MS);
      if (!sumsRes.ok) return sumsRes;
      return shell.downloadFile(`${base}/${asset}`, assetPath, INSTALL_EXEC_TIMEOUT_MS);
    },
    fetchPage: (page) =>
      shell.fetchText(`https://api.github.com/repos/${repo}/releases?per_page=${RELEASES_PER_PAGE}&page=${page}`, CONTROL_EXEC_TIMEOUT_MS),
  });

  let attempt = httpAttempt;
  let usedGh = false;
  if (!attempt.ok && (isAuthOrNotFoundError(attempt.error) || !attempt.error || !attempt.listed)) {
    const ghBin = await ctx.getAuthedGh();
    if (ghBin) {
      const ghAttempt = await tryReleaseChannel({
        exactTag,
        tryTag: (tag) =>
          safeExec(
            exec,
            ghBin,
            ["release", "download", tag, "--repo", repo, "--pattern", "SHA256SUMS", "--pattern", asset, "--dir", dlDir, "--clobber"],
            shell.execOpts(INSTALL_EXEC_TIMEOUT_MS),
          ),
        fetchPage: (page) =>
          safeExec(exec, ghBin, ["api", `repos/${repo}/releases?per_page=${RELEASES_PER_PAGE}&page=${page}`], shell.execOpts(CONTROL_EXEC_TIMEOUT_MS)),
      });
      if (ghAttempt.ok) usedGh = true;
      // gh reads private repositories, so its view of the release list wins.
      attempt = ghAttempt.ok || ghAttempt.listed ? ghAttempt : attempt;
    }
  }

  if (!attempt.ok) {
    return { ok: false, fatal: false, error: describeMissingRelease({ repo, version, listed: attempt.listed, newest: attempt.newest }) };
  }

  const sumsText = await shell.readText(sumsPath);
  if (!sumsText) return { ok: false, fatal: true, error: msg("install.sumsMissing") };
  const expected = findChecksumForAsset(sumsText, asset);
  if (!expected) return { ok: false, fatal: true, error: msg("install.checksumMissing", { asset }) };

  const hashRes = await shell.sha256(assetPath);
  if (!hashRes.ok) return { ok: false, fatal: true, error: hashRes.error };
  if (hashRes.hash !== expected) {
    return {
      ok: false,
      fatal: true,
      error: msg("install.checksumMismatch", {
        asset,
        expected: expected.slice(0, 12),
        actual: hashRes.hash.slice(0, 12),
      }),
    };
  }

  const extractRes = await shell.extractBinary({
    archivePath: assetPath,
    archiveKind: "binary",
    extractDir: shell.joinPath(tmpDir, "extract"),
    outBin: tmpBin,
  });
  if (!extractRes.ok) {
    return { ok: false, fatal: true, error: msg("install.extractFailed", { asset, detail: extractRes.error || "" }) };
  }
  return { ok: true, strategy: usedGh ? "github_release_gh" : "github_release" };
}

// --- Acquisition ladder on one host -----------------------------------------

async function acquireBinaryOnHost({
  ctx, target, tmpDir, tmpBin, version, repo, step, strategies,
  sourceOpts = null, copyOpts = null, remoteHostLabel = "", preResolvedCliDir = undefined,
}) {
  const { shell } = ctx;
  const host = remoteHostLabel;
  const platform = `${target.os}/${target.arch}`;
  const goMissingNote = host ? msg("install.note.goMissingOn", { host }) : msg("install.note.goMissingLocal");
  const notes = [];
  let strategy = null;
  let discoveredCliDir = typeof preResolvedCliDir === "string" ? preResolvedCliDir : "";

  if (strategies.includes("source")) {
    if (preResolvedCliDir === undefined) discoveredCliDir = await shell.findSourceCheckout(sourceOpts || {});
    if (discoveredCliDir) {
      const goBin = await ctx.getGo();
      if (goBin) {
        step(host ? msg("installer.step.buildingOn", { platform, host }) : msg("installer.step.buildingFor", { platform }));
        const buildRes = await shell.buildGoBinary({ cliDir: discoveredCliDir, targetOs: target.os, targetArch: target.arch, goBin, version, outBin: tmpBin });
        if (buildRes.ok) strategy = host ? "remote_source" : "local_source";
        else {
          notes.push(
            host
              ? msg("install.note.remoteBuildFailed", { host, detail: buildRes.error })
              : msg("install.note.localBuildFailed", { detail: buildRes.error }),
          );
        }
      } else {
        notes.push(goMissingNote);
      }
    }
  }

  if (!strategy && strategies.includes("local_binary") && copyOpts?.executable) {
    step(msg("installer.step.preparingLocalBinary"));
    const copyRes = await shell.copyLocalBinary({ executable: copyOpts.executable, home: copyOpts.home || "", outBin: tmpBin });
    if (copyRes.ok) strategy = "local_binary";
    else notes.push(msg("install.note.reuseLocalBinaryFailed"));
  }

  if (!strategy && strategies.includes("release")) {
    step(host ? msg("installer.step.downloadingOn", { version, host }) : msg("installer.step.downloading", { version }));
    const relRes = await acquireFromGithubRelease({ ctx, target, version, repo, tmpDir, tmpBin });
    if (relRes.ok) strategy = host ? `remote_${relRes.strategy}` : relRes.strategy;
    else if (relRes.fatal) return { ok: false, fatal: true, error: relRes.error, cliDir: discoveredCliDir, notes };
    else notes.push(relRes.error);
  }

  if (!strategy && strategies.includes("gh_source")) {
    const ghBin = await ctx.getAuthedGh();
    const goBin = await ctx.getGo();
    if (ghBin && goBin) {
      step(
        host
          ? msg("installer.step.buildingFromRepoOn", { repo, ref: SOURCE_REF, host })
          : msg("installer.step.buildingFromRepo", { repo, ref: SOURCE_REF }),
      );
      const arcRes = await shell.fetchGhSourceArchive({ ghBin, repo, ref: SOURCE_REF, tmpDir });
      if (arcRes.ok && arcRes.cliDir) {
        const buildRes = await shell.buildGoBinary({ cliDir: arcRes.cliDir, targetOs: target.os, targetArch: target.arch, goBin, version, outBin: tmpBin });
        if (buildRes.ok) strategy = host ? "remote_gh_source" : "gh_source";
        else {
          notes.push(
            host
              ? msg("install.note.remoteRepoBuildFailed", { repo, ref: SOURCE_REF, host, detail: buildRes.error })
              : msg("install.note.localRepoBuildFailed", { repo, ref: SOURCE_REF, detail: buildRes.error }),
          );
        }
      } else if (arcRes.missingPiece) {
        notes.push(msg("install.note.repoMissingPiece", { repo, ref: SOURCE_REF }));
      } else {
        notes.push(
          host
            ? msg("install.note.ghFetchFailedOn", { repo, host })
            : msg("install.note.ghFetchFailed", { repo }),
        );
      }
    } else if (!goBin) {
      if (!notes.some((n) => noteIdentity(n) === noteIdentity(goMissingNote))) notes.push(goMissingNote);
    } else {
      notes.push(
        host
          ? msg("install.note.ghNotAuthenticatedOn", { host })
          : msg("install.note.ghNotAuthenticated"),
      );
    }
  }

  return strategy
    ? { ok: true, strategy, cliDir: discoveredCliDir, notes }
    : { ok: false, fatal: false, cliDir: discoveredCliDir, notes };
}

function acquireFailedError(platform, notes, host = "") {
  if (host) {
    return notes.length > 0
      ? msg("install.acquireFailedOnWithNotes", { platform, host, notes })
      : msg("install.acquireFailedOn", { platform, host });
  }
  return notes.length > 0
    ? msg("install.acquireFailedLocalWithNotes", { platform, notes })
    : msg("install.acquireFailedLocal", { platform });
}

// --- Deploy on the target host -----------------------------------------------

async function acquireAndDeployDirectly({ ctx, target, version, repo, step, home = "", sourceOpts, remoteHostLabel = "" }) {
  const { shell } = ctx;
  const tmpRes = await shell.createTempDir();
  if (!tmpRes.ok) {
    return {
      done: !remoteHostLabel,
      cliDir: "",
      notes: [remoteHostLabel ? msg("install.note.stagingFailedOn", { host: remoteHostLabel }) : tmpRes.error],
      result: { ok: false, error: tmpRes.error, manualCommand: shell.defaultInstallCommand },
    };
  }
  const tmpDir = tmpRes.path;
  try {
    const tmpBin = shell.joinPath(tmpDir, "herdr-accounts");
    const acq = await acquireBinaryOnHost({
      ctx, target, tmpDir, tmpBin, version, repo, step,
      strategies: ["source", "release", "gh_source"],
      sourceOpts,
      remoteHostLabel,
    });
    const manualCommand = shell.checkoutManualCommand(acq.cliDir);
    if (!acq.ok) {
      const error = acq.fatal ? acq.error : acquireFailedError(`${target.os}/${target.arch}`, acq.notes, remoteHostLabel);
      return { done: acq.fatal || !remoteHostLabel, cliDir: acq.cliDir, notes: acq.notes, result: { ok: false, error, manualCommand } };
    }
    step(
      remoteHostLabel
        ? msg("installer.step.installingBinaryOn", { host: remoteHostLabel })
        : msg("installer.step.installingBinary"),
    );
    const deployRes = await shell.deployLocalBinary({ tmpBin, stageName: createStageName(), home });
    if (!deployRes.ok) {
      return { done: true, cliDir: acq.cliDir, notes: acq.notes, result: { ok: false, error: deployRes.error, manualCommand } };
    }
    return {
      done: true,
      cliDir: acq.cliDir,
      notes: acq.notes,
      result: { ok: true, executable: deployRes.executable, reported: deployRes.reported, strategy: acq.strategy },
    };
  } finally {
    await shell.removeTempDir(tmpDir);
  }
}

async function acquireLocallyAndUpload({
  localCtx, remoteShell, target, cleanMachine, version, repo, step, strategies,
  hcMissingNote, fatalOnUploadError, preResolvedCliDir = undefined, copyOpts = null, remoteCliDir = "",
}) {
  const { shell: localShell } = localCtx;
  const hcBin = await localCtx.getHc();
  if (!hcBin) return { done: false, notes: [hcMissingNote] };

  const tmpRes = await localShell.createTempDir();
  if (!tmpRes.ok) return { done: false, notes: [msg("install.note.localStagingFailed")] };
  const tmpDir = tmpRes.path;
  try {
    const tmpBin = localShell.joinPath(tmpDir, "herdr-accounts");
    const acq = await acquireBinaryOnHost({ ctx: localCtx, target, tmpDir, tmpBin, version, repo, step, strategies, preResolvedCliDir, copyOpts });
    const manualCommand = remoteShell.checkoutManualCommand(remoteCliDir);
    if (!acq.ok) {
      if (acq.fatal) return { done: true, notes: acq.notes, result: { ok: false, error: acq.error, manualCommand } };
      return { done: false, notes: acq.notes };
    }

    step(msg("installer.step.uploadingTo", { host: cleanMachine }));
    const remoteStageRel = `.local/bin/${createStageName()}`;
    const uploadRes = await localShell.uploadToRemote({ hcBin, machine: cleanMachine, remoteStageRel, localBin: tmpBin });
    if (!uploadRes.ok) {
      const detail = uploadRes.error || msg("install.genericUploadError");
      if (!fatalOnUploadError) return { done: false, notes: [...acq.notes, msg("install.note.hcUploadFailed", { detail })] };
      return { done: true, notes: acq.notes, result: { ok: false, error: msg("install.uploadFailed", { host: cleanMachine, detail }), manualCommand } };
    }

    const finalizeRes = await remoteShell.finalizeRemoteBinary({ remoteStageRel });
    if (!finalizeRes.ok) {
      return {
        done: true,
        notes: acq.notes,
        result: { ok: false, error: msg("install.verifyFailed", { host: cleanMachine, detail: finalizeRes.error }), manualCommand },
      };
    }
    return {
      done: true,
      notes: acq.notes,
      result: { ok: true, executable: finalizeRes.executable, reported: finalizeRes.reported, strategy: acq.strategy },
    };
  } finally {
    await localShell.removeTempDir(tmpDir);
  }
}

// --- Remote flow: local build or copy + hc upload, then remote direct, then local release + upload

async function installRemoteHost({ localShell, remoteShell, exec, readTextFile, appHome, home, props, localExecutable, cleanMachine, version, repo, step }) {
  step(msg("installer.step.checkingRemotePlatform", { host: cleanMachine }));
  const platRes = await remoteShell.detectPlatform();
  if (!platRes.ok) return { ok: false, error: platRes.error, manualCommand: remoteShell.defaultInstallCommand };
  const { target } = platRes;
  const localCtx = createShellContext(localShell, exec);
  const remoteCtx = createShellContext(remoteShell, exec);
  const notes = [];

  const localSourceOpts = await resolveLocalSourceOpts(props, readTextFile, appHome);
  const localCliDir = await localShell.findSourceCheckout(localSourceOpts);
  let localGo = "";
  if (localCliDir) {
    localGo = await localCtx.getGo();
    if (!localGo) notes.push(msg("install.note.goMissingLocal"));
  }
  let canCopyLocal = false;
  if (!(localCliDir && localGo) && typeof localExecutable === "string" && localExecutable.trim()) {
    const localPlatRes = await localShell.detectPlatform();
    canCopyLocal = localPlatRes.ok && localPlatRes.target.os === target.os && localPlatRes.target.arch === target.arch;
  }
  if ((localCliDir && localGo) || canCopyLocal) {
    const strategies = [];
    if (localCliDir && localGo) strategies.push("source");
    if (canCopyLocal) strategies.push("local_binary");
    const viaLocal = await acquireLocallyAndUpload({
      localCtx, remoteShell, target, cleanMachine, version, repo, step, strategies,
      hcMissingNote: msg("install.note.hcMissing"),
      fatalOnUploadError: false,
      preResolvedCliDir: localCliDir,
      copyOpts: canCopyLocal ? { executable: localExecutable.trim(), home } : null,
    });
    if (viaLocal.done) return viaLocal.result;
    notes.push(...viaLocal.notes);
  }

  const hostSourceDir = typeof props?.sourceDirs?.[cleanMachine] === "string" ? props.sourceDirs[cleanMachine].trim() : "";
  const direct = await acquireAndDeployDirectly({
    ctx: remoteCtx, target, version, repo, step,
    remoteHostLabel: cleanMachine,
    sourceOpts: { appHome: "", savedSourceDir: "", explicitDirs: [hostSourceDir].filter(Boolean) },
  });
  if (direct.done) return direct.result;
  notes.push(...direct.notes);
  const remoteCliDir = direct.cliDir || "";

  const airGapped = await acquireLocallyAndUpload({
    localCtx, remoteShell, target, cleanMachine, version, repo, step,
    strategies: ["release", "gh_source"],
    hcMissingNote: msg("install.note.hcMissingAirGapped"),
    fatalOnUploadError: true,
    remoteCliDir,
  });
  if (airGapped.done) return airGapped.result;
  notes.push(...airGapped.notes);

  return {
    ok: false,
    error: acquireFailedError(`${target.os}/${target.arch}`, dedupeNotes(notes), cleanMachine),
    manualCommand: remoteShell.checkoutManualCommand(remoteCliDir),
  };
}

// --- Public entry point --------------------------------------------------------

// Resolves `{ ok: true, executable, reported, strategy }` or
// `{ ok: false, error, manualCommand }`; never throws.
export async function installOrUpgradeCli({
  exec,
  readTextFile = null,
  appHome = "",
  home = "",
  props = {},
  machine = null,
  localExecutable = null,
  platform = "",
  wsl = false,
  targetVersion = EXPECTED_CLI_VERSION,
  repoSlug = REPO_SLUG,
  onStep = null,
  shells = null,
} = {}) {
  const step = typeof onStep === "function" ? onStep : () => {};
  const cleanMachine = typeof machine === "string" && machine.trim() ? machine.trim() : null;
  const version = String(targetVersion || EXPECTED_CLI_VERSION).trim().replace(/^v/, "") || EXPECTED_CLI_VERSION;
  const repo = String(repoSlug || REPO_SLUG).trim() || REPO_SLUG;

  if (!shells?.local && isNativeWindowsHost({ platform, wsl })) {
    return {
      ok: false,
      error: msg("install.windowsNeedsWsl"),
      manualCommand: INSTALL_COMMAND,
    };
  }

  try {
    const localShell = shells?.local || createPosixShell({ exec, readTextFile, safeExec, machine: null });
    if (!cleanMachine) {
      step(msg("installer.step.checkingLocalPlatform"));
      const platRes = await localShell.detectPlatform();
      if (!platRes.ok) return { ok: false, error: platRes.error, manualCommand: localShell.defaultInstallCommand };
      const sourceOpts = await resolveLocalSourceOpts(props, readTextFile, appHome);
      const outcome = await acquireAndDeployDirectly({
        ctx: createShellContext(localShell, exec), target: platRes.target, version, repo, step, home, sourceOpts,
      });
      return outcome.result;
    }
    const remoteShell = shells?.remote || createPosixShell({ exec, readTextFile, safeExec, machine: cleanMachine });
    return await installRemoteHost({ localShell, remoteShell, exec, readTextFile, appHome, home, props, localExecutable, cleanMachine, version, repo, step });
  } catch (err) {
    return {
      ok: false,
      error: String(err?.message ?? err ?? "").trim() || msg("install.genericInstallError"),
      manualCommand: cleanMachine ? REMOTE_INSTALL_COMMAND : INSTALL_COMMAND,
    };
  }
}
