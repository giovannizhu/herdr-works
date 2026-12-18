// Pure GPUI-free owner of one-click Host Daemon installation and upgrade
// on local (POSIX and native Windows) and connected remote machines.
// Never runs automatically on startup — only invoked when the user explicitly
// clicks Install or Update.

import {
  CONTROL_EXEC_TIMEOUT_MS,
  DEFAULT_EXEC_TIMEOUT_MS,
  EXPECTED_BINARY_VERSION,
  INSTALL_EXEC_TIMEOUT_MS,
  REPO_SLUG,
  buildManualHookCommand,
  compareSemver,
  isNativeWindowsHost,
  unwrapCliEnvelope,
} from "./protocol.js";
import { msg } from "./i18n.js";
import { createPosixShell } from "./installer-posix.js";
import { createWindowsShell } from "./installer-windows.js";

const RELEASE_TAG_RE = /^herdr-agy-resume-v(\d+\.\d+\.\d+)$/;
const RELEASES_PER_PAGE = 100;
const MAX_RELEASE_PAGES = 20;

// --- OS-Agnostic Helpers -----------------------------------------------------

async function safeExec(exec, cmd, args, opts = {}) {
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
    return {
      ok: false,
      code: -1,
      stdout: "",
      stderr: "",
      error: String(err?.message ?? err ?? "exec failed").trim(),
    };
  }
}

function findChecksumForAsset(sumsText, assetName) {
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
  return /\b(401|403|404)\b|not\s+found|forbidden|unauthorized|returned\s+error:\s*(401|403|404)/i.test(
    String(errText ?? ""),
  );
}

async function readSavedSourceDir(readTextFile, appHome) {
  if (typeof readTextFile !== "function" || !appHome) return "";
  const cleanAppHome = String(appHome).trim().replace(/[\\/]+$/, "");
  if (!cleanAppHome) return "";
  const sep = cleanAppHome.includes("\\") ? "\\" : "/";
  const path = `${cleanAppHome}${sep}data${sep}herdr-works${sep}agy-auto-resume${sep}source.json`;
  try {
    const raw = await readTextFile(path);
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
  return {
    appHome: String(appHome || ""),
    savedSourceDir,
    explicitDirs: propsSourceDir ? [propsSourceDir] : [],
  };
}

function releaseSpecForTarget(target) {
  if (target.os === "windows") {
    return {
      asset: `herdr-agy-resume-windows-${target.arch}.zip`,
      archiveKind: "zip",
      binaryName: "herdr-agy-resume.exe",
    };
  }
  return {
    asset: `herdr-agy-resume-${target.os}-${target.arch}.tar.gz`,
    archiveKind: "tar.gz",
    binaryName: "herdr-agy-resume",
  };
}

function createStageName() {
  return `.herdr-agy-resume.stage.${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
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
      if (!ghBin) {
        cache.set("authed_gh", "");
        return "";
      }
      const authRes = await safeExec(exec, ghBin, ["auth", "status"], shell.execOpts(DEFAULT_EXEC_TIMEOUT_MS));
      const result = authRes.ok ? ghBin : "";
      cache.set("authed_gh", result);
      return result;
    },
  };
}

// --- Unified GitHub Release Acquisition Engine -------------------------------

async function fetchNewestStableReleaseTag(fetchPage) {
  const allTags = [];
  for (let page = 1; page <= MAX_RELEASE_PAGES; page += 1) {
    const res = await fetchPage(page);
    if (!res.ok) break;
    const parsed = parseStableReleasePage(res.stdout);
    if (!parsed.ok) break;
    allTags.push(...parsed.tags);
    if (parsed.count < RELEASES_PER_PAGE) break;
  }
  return pickNewestStableTag(allTags);
}

async function tryReleaseChannel({ exactTag, tryTag, fetchPage }) {
  const exactRes = await tryTag(exactTag);
  if (exactRes.ok) return { ok: true, error: "" };
  let lastErr = exactRes.error;
  const newest = await fetchNewestStableReleaseTag(fetchPage);
  if (newest && newest !== exactTag) {
    const newestRes = await tryTag(newest);
    if (newestRes.ok) return { ok: true, error: "" };
    lastErr = newestRes.error;
  }
  return { ok: false, error: lastErr };
}

async function acquireFromGithubRelease({ ctx, target, version, repo, tmpDir, tmpBin }) {
  const { shell, exec } = ctx;
  const { asset, archiveKind, binaryName } = releaseSpecForTarget(target);
  const dlDir = shell.joinPath(tmpDir, "release");
  await shell.makeDir(dlDir);

  const exactTag = `herdr-agy-resume-v${version}`;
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
      shell.fetchText(
        `https://api.github.com/repos/${repo}/releases?per_page=${RELEASES_PER_PAGE}&page=${page}`,
        CONTROL_EXEC_TIMEOUT_MS,
      ),
  });

  let downloaded = httpAttempt.ok;
  let usedGh = false;
  let lastErr = httpAttempt.error;

  if (!downloaded && (isAuthOrNotFoundError(lastErr) || !lastErr)) {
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
          safeExec(
            exec,
            ghBin,
            ["api", `repos/${repo}/releases?per_page=${RELEASES_PER_PAGE}&page=${page}`],
            shell.execOpts(CONTROL_EXEC_TIMEOUT_MS),
          ),
      });
      if (ghAttempt.ok) {
        downloaded = true;
        usedGh = true;
      } else {
        lastErr = ghAttempt.error;
      }
    }
  }

  if (!downloaded) {
    return { ok: false, fatal: false, error: lastErr || msg("install.noReleaseArchive", { asset }) };
  }

  const sumsText = await shell.readText(sumsPath);
  if (!sumsText) return { ok: false, fatal: true, error: msg("install.sumsMissing") };
  const expected = findChecksumForAsset(sumsText, asset);
  if (!expected) {
    return { ok: false, fatal: true, error: msg("install.checksumMissing", { asset }) };
  }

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
    archiveKind,
    extractDir: shell.joinPath(tmpDir, "extract"),
    outBin: tmpBin,
    binaryName,
  });
  if (!extractRes.ok) {
    return { ok: false, fatal: true, error: msg("install.extractFailed", { asset, detail: extractRes.error }) };
  }

  return { ok: true, strategy: usedGh ? "github_release_gh" : "github_release" };
}

// --- Unified Host Acquisition Ladder -----------------------------------------

async function acquireBinaryOnHost({
  ctx,
  target,
  tmpDir,
  tmpBin,
  version,
  repo,
  step,
  strategies,
  sourceOpts = null,
  copyOpts = null,
  remoteHostLabel = "",
  preResolvedCliDir = undefined,
}) {
  const { shell } = ctx;
  const isRemoteTarget = Boolean(remoteHostLabel);
  const scoped = (localKey, remoteKey, detail) =>
    msg(isRemoteTarget ? remoteKey : localKey, { detail });
  const goMissingNote = isRemoteTarget
    ? msg("note.goMissingOn", { host: remoteHostLabel })
    : msg("note.goMissingLocal");
  const platform = `${target.os}/${target.arch}`;
  const notes = [];
  let strategy = null;
  let discoveredCliDir = typeof preResolvedCliDir === "string" ? preResolvedCliDir : "";

  if (strategies.includes("source")) {
    if (preResolvedCliDir === undefined) {
      discoveredCliDir = await shell.findSourceCheckout(sourceOpts || {});
    }
    if (discoveredCliDir) {
      const goBin = await ctx.getGo();
      if (goBin) {
        step(
          isRemoteTarget
            ? msg("step.buildingOn", { host: remoteHostLabel, platform })
            : msg("step.buildingFor", { platform }),
        );
        const buildRes = await shell.buildGoBinary({
          cliDir: discoveredCliDir,
          targetOs: target.os,
          targetArch: target.arch,
          goBin,
          version,
          outBin: tmpBin,
        });
        if (buildRes.ok) strategy = isRemoteTarget ? "remote_source" : "local_source";
        else notes.push(scoped("note.localBuildFailed", "note.remoteBuildFailed", buildRes.error));
      } else {
        notes.push(goMissingNote);
      }
    }
  }

  if (!strategy && strategies.includes("local_binary") && copyOpts?.executable) {
    step(msg("step.preparingBinary"));
    const copyRes = await shell.copyLocalBinary({ executable: copyOpts.executable, home: copyOpts.home || "", outBin: tmpBin });
    if (copyRes.ok) strategy = "local_binary";
    else notes.push(msg("note.reuseLocalBinaryFailed"));
  }

  if (!strategy && strategies.includes("release")) {
    step(
      isRemoteTarget
        ? msg("step.downloadingOn", { version, host: remoteHostLabel })
        : msg("step.downloading", { version }),
    );
    const relRes = await acquireFromGithubRelease({ ctx, target, version, repo, tmpDir, tmpBin });
    if (relRes.ok) strategy = isRemoteTarget ? `remote_${relRes.strategy}` : relRes.strategy;
    else if (relRes.fatal) return { ok: false, fatal: true, error: relRes.error, cliDir: discoveredCliDir, notes };
    else notes.push(scoped("note.localReleaseUnavailable", "note.remoteReleaseUnavailable", relRes.error));
  }

  if (!strategy && strategies.includes("gh_source")) {
    const ghBin = await ctx.getAuthedGh();
    const goBin = await ctx.getGo();
    if (ghBin && goBin) {
      step(
        isRemoteTarget
          ? msg("step.buildingFromRepoOn", { host: remoteHostLabel })
          : msg("step.buildingFromRepo"),
      );
      const arcRes = await shell.fetchGhSourceArchive({ ghBin, repo, tmpDir });
      if (arcRes.ok && arcRes.cliDir) {
        const buildRes = await shell.buildGoBinary({
          cliDir: arcRes.cliDir,
          targetOs: target.os,
          targetArch: target.arch,
          goBin,
          version,
          outBin: tmpBin,
        });
        if (buildRes.ok) strategy = isRemoteTarget ? "remote_gh_source" : "gh_source";
        else notes.push(scoped("note.localRepoBuildFailed", "note.remoteRepoBuildFailed", buildRes.error));
      } else {
        notes.push(
          isRemoteTarget
            ? msg("note.ghFetchFailedOn", { host: remoteHostLabel })
            : msg("note.ghFetchFailed"),
        );
      }
    } else if (!goBin) {
      if (!notes.some((n) => n?.key === goMissingNote.key)) notes.push(goMissingNote);
    } else if (!ghBin) {
      notes.push(
        isRemoteTarget
          ? msg("note.ghNotAuthenticatedOn", { host: remoteHostLabel })
          : msg("note.ghNotAuthenticated"),
      );
    }
  }

  return strategy
    ? { ok: true, strategy, cliDir: discoveredCliDir, notes }
    : { ok: false, fatal: false, cliDir: discoveredCliDir, notes };
}

// --- Shared Direct Deploy, Upload & Setup Bridges ----------------------------

async function runTargetSetup(targetShell, installedExecutable, strategy) {
  const setupRes = await targetShell.runSetup(installedExecutable);
  const env = unwrapCliEnvelope(setupRes);
  if (!setupRes.ok || !env.ok) {
    const detail = env.error || setupRes.error || msg("install.setupDidNotSucceed");
    return {
      ok: false,
      error: msg("install.setupFailed", { detail }),
      manualCommand: buildManualHookCommand(installedExecutable, { isWindows: targetShell.isWindows }),
    };
  }
  return { ok: true, executable: installedExecutable, strategy, payload: env.payload };
}

async function acquireAndDeployDirectly({ ctx, target, version, repo, step, home = "", sourceOpts, remoteHostLabel = "" }) {
  const { shell } = ctx;
  const tmpRes = await shell.createTempDir();
  if (!tmpRes.ok) {
    return {
      done: !remoteHostLabel,
      cliDir: "",
      notes: [remoteHostLabel ? msg("note.stagingFailedOn", { host: remoteHostLabel }) : tmpRes.error],
      result: { ok: false, error: tmpRes.error, manualCommand: shell.defaultInstallCommand },
    };
  }

  const tmpDir = tmpRes.path;
  try {
    const { binaryName } = releaseSpecForTarget(target);
    const tmpBin = shell.joinPath(tmpDir, binaryName);
    const acq = await acquireBinaryOnHost({
      ctx, target, tmpDir, tmpBin, version, repo, step,
      strategies: ["source", "release", "gh_source"],
      sourceOpts,
      remoteHostLabel,
    });
    const fallbackManual = shell.checkoutManualCommand(acq.cliDir);

    if (!acq.ok) {
      if (acq.fatal) {
        return { done: true, cliDir: acq.cliDir, notes: acq.notes, result: { ok: false, error: acq.error, manualCommand: fallbackManual } };
      }
      const platform = `${target.os}/${target.arch}`;
      return {
        done: !remoteHostLabel,
        cliDir: acq.cliDir,
        notes: acq.notes,
        result: {
          ok: false,
          error:
            acq.notes.length > 0
              ? msg("install.acquireFailedLocalWithNotes", { platform, notes: acq.notes })
              : msg("install.acquireFailedLocal", { platform }),
          manualCommand: fallbackManual,
        },
      };
    }

    step(
      remoteHostLabel
        ? msg("step.installingBinaryOn", { host: remoteHostLabel })
        : msg("step.installingBinary"),
    );
    const deployRes = await shell.deployLocalBinary({ tmpBin, stageName: createStageName(), home });
    if (!deployRes.ok) {
      const detail = deployRes.error || msg("install.genericInstallError");
      return {
        done: true,
        cliDir: acq.cliDir,
        notes: acq.notes,
        result: {
          ok: false,
          error: remoteHostLabel
            ? msg("install.binaryFailedOn", { host: remoteHostLabel, detail })
            : msg("install.binaryFailedLocal", { detail }),
          manualCommand: fallbackManual,
        },
      };
    }

    step(msg("step.configuring"));
    const setupResult = await runTargetSetup(shell, deployRes.executable, acq.strategy);
    return { done: true, cliDir: acq.cliDir, notes: acq.notes, result: setupResult };
  } finally {
    await shell.removeTempDir(tmpDir);
  }
}

async function acquireLocallyAndUpload({
  localCtx,
  remoteShell,
  target,
  cleanMachine,
  version,
  repo,
  step,
  strategies,
  hcMissingNote,
  fatalOnUploadError,
  preResolvedCliDir = undefined,
  copyOpts = null,
  remoteCliDir = "",
}) {
  const { shell: localShell } = localCtx;
  const hcBin = await localCtx.getHc();
  if (!hcBin) return { done: false, notes: [hcMissingNote] };

  const tmpRes = await localShell.createTempDir();
  if (!tmpRes.ok) return { done: false, notes: [msg("note.localStagingFailed")] };

  const tmpDir = tmpRes.path;
  try {
    const tmpBin = localShell.joinPath(tmpDir, "herdr-agy-resume");
    const acq = await acquireBinaryOnHost({
      ctx: localCtx, target, tmpDir, tmpBin, version, repo, step,
      strategies,
      preResolvedCliDir,
      copyOpts,
    });
    const fallbackManual = remoteShell.checkoutManualCommand(remoteCliDir);

    if (!acq.ok) {
      if (acq.fatal) {
        return { done: true, notes: acq.notes, result: { ok: false, error: acq.error, manualCommand: fallbackManual } };
      }
      return { done: false, notes: acq.notes };
    }

    step(msg("step.uploadingTo", { host: cleanMachine }));
    const remoteStageRel = `.local/bin/${createStageName()}`;
    const uploadRes = await localShell.uploadToRemote({ hcBin, machine: cleanMachine, remoteStageRel, localBin: tmpBin });
    if (!uploadRes.ok) {
      if (!fatalOnUploadError) {
        return {
          done: false,
          notes: [
            ...acq.notes,
            msg("note.hcUploadFailed", { detail: uploadRes.error || msg("install.genericUploadError") }),
          ],
        };
      }
      return {
        done: true,
        notes: acq.notes,
        result: {
          ok: false,
          error: msg("install.uploadFailed", {
            host: cleanMachine,
            detail: uploadRes.error || msg("install.genericUploadError"),
          }),
          manualCommand: fallbackManual,
        },
      };
    }

    const finalizeRes = await remoteShell.finalizeRemoteBinary({ remoteStageRel });
    if (!finalizeRes.ok) {
      return {
        done: true,
        notes: acq.notes,
        result: {
          ok: false,
          error: msg("install.verifyFailed", {
            host: cleanMachine,
            detail: finalizeRes.error || msg("install.genericVerifyError"),
          }),
          manualCommand: fallbackManual,
        },
      };
    }

    step(msg("step.configuring"));
    const setupResult = await runTargetSetup(remoteShell, finalizeRes.executable, acq.strategy);
    return { done: true, notes: acq.notes, result: setupResult };
  } finally {
    await localShell.removeTempDir(tmpDir);
  }
}

// --- Remote Install Flow (POSIX or Native Windows local -> Remote POSIX) -----

async function installRemoteHost({
  localShell, remoteShell, exec, readTextFile, appHome, home, props,
  localExecutable, cleanMachine, version, repo, step,
}) {
  step(msg("step.checkingPlatform"));
  const platRes = await remoteShell.detectPlatform();
  if (!platRes.ok) {
    return { ok: false, error: platRes.error, manualCommand: remoteShell.defaultInstallCommand };
  }
  const { target } = platRes;
  const localCtx = createShellContext(localShell, exec);
  const remoteCtx = createShellContext(remoteShell, exec);
  const notes = [];

  // Step 2a: Local source cross-compile or same-platform binary copy -> `hc` upload.
  const localSourceOpts = await resolveLocalSourceOpts(props, readTextFile, appHome);
  const localCliDir = await localShell.findSourceCheckout(localSourceOpts);
  let localGo = "";
  if (localCliDir) {
    localGo = await localCtx.getGo();
    if (!localGo) notes.push(msg("note.goMissingLocal"));
  }
  let canCopyLocal = false;
  if (!(localCliDir && localGo) && !localShell.isWindows && typeof localExecutable === "string" && localExecutable.trim()) {
    const localPlatRes = await localShell.detectPlatform();
    if (localPlatRes.ok && localPlatRes.target.os === target.os && localPlatRes.target.arch === target.arch) {
      canCopyLocal = true;
    }
  }
  if ((localCliDir && localGo) || canCopyLocal) {
    const strategies = [];
    if (localCliDir && localGo) strategies.push("source");
    if (canCopyLocal) strategies.push("local_binary");
    const step2a = await acquireLocallyAndUpload({
      localCtx, remoteShell, target, cleanMachine, version, repo, step, strategies,
      hcMissingNote: msg("note.hcMissing"),
      fatalOnUploadError: false,
      preResolvedCliDir: localCliDir,
      copyOpts: canCopyLocal ? { executable: localExecutable.trim(), home } : null,
    });
    if (step2a.done) return step2a.result;
    notes.push(...step2a.notes);
  }

  // Step 2b: Remote Direct Install — 100% on `{ on: cleanMachine }`, zero local shell / `hc`.
  const hostSourceDir = typeof props?.sourceDirs?.[cleanMachine] === "string" ? props.sourceDirs[cleanMachine].trim() : "";
  const remoteSourceDir = typeof props?.remoteSourceDir === "string" ? props.remoteSourceDir.trim() : "";
  const step2b = await acquireAndDeployDirectly({
    ctx: remoteCtx,
    target,
    version,
    repo,
    step,
    remoteHostLabel: cleanMachine,
    sourceOpts: { appHome: "", savedSourceDir: "", explicitDirs: [hostSourceDir, remoteSourceDir].filter(Boolean) },
  });
  if (step2b.done) return step2b.result;
  notes.push(...step2b.notes);
  const remoteCliDir = step2b.cliDir || "";

  // Step 2c: Air-gapped remote fallback — acquire locally (release or `gh` source + `go`) -> `hc` upload.
  const step2c = await acquireLocallyAndUpload({
    localCtx, remoteShell, target, cleanMachine, version, repo, step,
    strategies: ["release", "gh_source"],
    hcMissingNote: msg("note.hcMissingAirGapped"),
    fatalOnUploadError: true,
    remoteCliDir,
  });
  if (step2c.done) return step2c.result;
  notes.push(...step2c.notes);

  const platform = `${target.os}/${target.arch}`;
  return {
    ok: false,
    error:
      notes.length > 0
        ? msg("install.acquireFailedWithNotes", { platform, notes })
        : msg("install.acquireFailed", { platform }),
    manualCommand: remoteShell.checkoutManualCommand(remoteCliDir),
  };
}

// --- Public Entry Point (single export) --------------------------------------

export async function installOrUpgradeHost({
  exec,
  readTextFile = null,
  appHome = "",
  home = "",
  props = {},
  machine = null,
  localExecutable = null,
  platform = "",
  wsl = false,
  targetVersion = EXPECTED_BINARY_VERSION,
  repoSlug = REPO_SLUG,
  onStep = null,
  shells = null,
} = {}) {
  const step = typeof onStep === "function" ? onStep : () => {};
  const cleanMachine = typeof machine === "string" && machine.trim() ? machine.trim() : null;
  const isNativeWindows = isNativeWindowsHost({ platform, wsl });
  const version =
    String(targetVersion || EXPECTED_BINARY_VERSION).trim().replace(/^v/, "") ||
    EXPECTED_BINARY_VERSION;
  const repo = String(repoSlug || REPO_SLUG).trim() || REPO_SLUG;

  const localShell =
    shells?.local ||
    (isNativeWindows
      ? createWindowsShell({ exec, readTextFile, safeExec })
      : createPosixShell({ exec, readTextFile, safeExec, machine: null }));

  if (!cleanMachine) {
    step(msg("step.checkingPlatform"));
    const platRes = await localShell.detectPlatform();
    if (!platRes.ok) {
      return { ok: false, error: platRes.error, manualCommand: localShell.defaultInstallCommand };
    }
    const sourceOpts = await resolveLocalSourceOpts(props, readTextFile, appHome);
    const localCtx = createShellContext(localShell, exec);
    const outcome = await acquireAndDeployDirectly({
      ctx: localCtx,
      target: platRes.target,
      version,
      repo,
      step,
      home,
      sourceOpts,
    });
    return outcome.result;
  }

  const remoteShell =
    shells?.remote ||
    createPosixShell({ exec, readTextFile, safeExec, machine: cleanMachine });

  return installRemoteHost({
    localShell, remoteShell, exec, readTextFile, appHome, home, props,
    localExecutable, cleanMachine, version, repo, step,
  });
}
