import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PIECE_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(PIECE_DIR, "..");
const INSTALLER = path.join(PIECE_DIR, "install.sh");
const WORKFLOW = path.join(REPO_ROOT, ".github", "workflows", "account-manager-release.yml");
const PLATFORMS = ["darwin-amd64", "darwin-arm64", "linux-amd64", "linux-arm64"];

function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function fakeReleaseDir(t) {
  const dir = makeTempDir("am-release-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sums = [];
  for (const plat of PLATFORMS) {
    const binPath = path.join(dir, `herdr-accounts-${plat}`);
    fs.writeFileSync(binPath, `#!/bin/sh\necho "herdr-accounts ${plat}"\n`, { mode: 0o755 });
    sums.push(`${sha256File(binPath)}  herdr-accounts-${plat}`);
  }
  fs.writeFileSync(path.join(dir, "SHA256SUMS"), `${sums.join("\n")}\n`, { mode: 0o644 });
  return dir;
}

function fakeTarballReleaseDir(t) {
  const dir = makeTempDir("am-tar-release-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const staging = makeTempDir("am-tar-stage-");
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const sums = [];
  for (const plat of PLATFORMS) {
    const bin = path.join(staging, "herdr-accounts");
    fs.writeFileSync(bin, `#!/bin/sh\necho "herdr-accounts tar-${plat}"\n`, { mode: 0o755 });
    const tarName = `herdr-accounts-${plat}.tar.gz`;
    const tarPath = path.join(dir, tarName);
    const res = spawnSync("tar", ["-czf", tarPath, "-C", staging, "herdr-accounts"], { encoding: "utf8" });
    assert.equal(res.status, 0, `tar failed: ${res.stderr}`);
    sums.push(`${sha256File(tarPath)}  ${tarName}`);
  }
  fs.writeFileSync(path.join(dir, "SHA256SUMS"), `${sums.join("\n")}\n`, { mode: 0o644 });
  return dir;
}

function makeInstallEnv(t, { kernel, machine, rosetta = false }) {
  const root = makeTempDir("am-inst-env-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const standin = path.join(root, "standin");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(standin, { recursive: true });

  fs.writeFileSync(
    path.join(standin, "uname"),
    `#!/bin/sh\ncase "$1" in -s) echo ${kernel} ;; -m) echo ${machine} ;; *) echo ${kernel} ;; esac\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(standin, "sysctl"),
    rosetta ? "#!/bin/sh\necho 1\n" : "#!/bin/sh\nexit 1\n",
    { mode: 0o755 },
  );
  // A gh that is never signed in keeps the release fallback off the network.
  fs.writeFileSync(path.join(standin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  // Provide a no-op herdr-app absent from standin; keep system PATH after standin.
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${standin}:${process.env.PATH || "/usr/bin:/bin"}`,
  };
  delete env.HERDR_APP_HOME;
  return { env, home, root };
}

function runInstaller(args, env) {
  return spawnSync(INSTALLER, args, { env, encoding: "utf8" });
}

test("install.sh --help prints usage and exits 0", (t) => {
  const { env } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const res = runInstaller(["--help"], env);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Usage: install\.sh/);
  assert.match(res.stdout, /--from-source/);
  assert.match(res.stdout, /--binary/);
  assert.match(res.stdout, /--link/);
});

test("install.sh rejects unknown and conflicting options", (t) => {
  const { env } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  assert.notEqual(runInstaller(["--bogus"], env).status, 0);
  const conflict1 = runInstaller(["--cli-only", "--mod-only"], env);
  assert.notEqual(conflict1.status, 0);
  assert.match(conflict1.stderr, /cannot be used together/);
  const conflict2 = runInstaller(["--from-source", "--binary", "/bin/true"], env);
  assert.notEqual(conflict2.status, 0);
  assert.match(conflict2.stderr, /cannot be used together/);
});

test("install.sh resolves all four platforms and Rosetta, verifies SHA256SUMS, and installs CLI + mod", (t) => {
  const release = fakeReleaseDir(t);
  const cases = [
    { kernel: "Darwin", machine: "arm64", want: "darwin-arm64" },
    { kernel: "Darwin", machine: "x86_64", want: "darwin-amd64" },
    { kernel: "Darwin", machine: "x86_64", rosetta: true, want: "darwin-arm64" },
    { kernel: "Linux", machine: "x86_64", want: "linux-amd64" },
    { kernel: "Linux", machine: "aarch64", want: "linux-arm64" },
  ];

  for (const c of cases) {
    const { env, home } = makeInstallEnv(t, c);
    const res = runInstaller(["--base-url", `file://${release}`], env);
    assert.equal(res.status, 0, `failed for ${c.kernel}/${c.machine}: ${res.stderr}`);

    const bin = path.join(home, ".local", "bin", "herdr-accounts");
    const ver = spawnSync(bin, ["--version"], { env, encoding: "utf8" });
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout.trim(), `herdr-accounts ${c.want}`);

    const modMain = path.join(home, ".config", "herdr-app", "mods", "account-manager", "main.js");
    assert.equal(fs.existsSync(modMain), true, "expected Herdr mod to be installed");
  }
});

test("install.sh supports .tar.gz release archives with SHA256SUMS verification", (t) => {
  const release = fakeTarballReleaseDir(t);
  const { env, home } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const res = runInstaller(["--base-url", `file://${release}`, "--cli-only"], env);
  assert.equal(res.status, 0, res.stderr);

  const bin = path.join(home, ".local", "bin", "herdr-accounts");
  const ver = spawnSync(bin, ["--version"], { env, encoding: "utf8" });
  assert.equal(ver.status, 0);
  assert.equal(ver.stdout.trim(), "herdr-accounts tar-linux-amd64");
  assert.equal(fs.existsSync(path.join(home, ".config", "herdr-app", "mods", "account-manager")), false);
});

test("install.sh refuses checksum mismatch and preserves existing binary", (t) => {
  const release = fakeReleaseDir(t);
  fs.writeFileSync(path.join(release, "herdr-accounts-darwin-arm64"), "#!/bin/sh\necho tampered\n", { mode: 0o755 });

  const { env, home } = makeInstallEnv(t, { kernel: "Darwin", machine: "arm64" });
  const bin = path.join(home, ".local", "bin", "herdr-accounts");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, "previous-binary", { mode: 0o755 });

  const res = runInstaller(["--base-url", `file://${release}`, "--cli-only"], env);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /checksum mismatch/i);
  assert.equal(fs.readFileSync(bin, "utf8"), "previous-binary");
  assert.deepEqual(fs.readdirSync(path.dirname(bin)), ["herdr-accounts"]);
});

test("install.sh refuses binary missing from SHA256SUMS", (t) => {
  const release = fakeReleaseDir(t);
  const filtered = fs
    .readFileSync(path.join(release, "SHA256SUMS"), "utf8")
    .split("\n")
    .filter((line) => line && !line.endsWith("linux-arm64"))
    .join("\n");
  fs.writeFileSync(path.join(release, "SHA256SUMS"), `${filtered}\n`, { mode: 0o644 });

  const { env, home } = makeInstallEnv(t, { kernel: "Linux", machine: "aarch64" });
  const res = runInstaller(["--base-url", `file://${release}`, "--cli-only"], env);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /not listed in SHA256SUMS/i);
  assert.equal(fs.existsSync(path.join(home, ".local", "bin", "herdr-accounts")), false);
});

test("install.sh selects newest account-manager-v* tag, skipping pre-releases and other pieces", (t) => {
  const root = makeTempDir("am-releases-api-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const tags = [
    "other-tool-v9.9.9",
    "account-manager-v0.11.0-rc1",
    "account-manager-v0.9.0",
    "account-manager-v0.10.0",
    "account-manager-v0.2.1",
  ];
  const list = tags.map((tag) => ({ tag_name: tag, name: tag, draft: false }));
  fs.writeFileSync(path.join(root, "releases.json"), JSON.stringify(list));

  for (const tag of [...tags, "latest"]) {
    if (!tag.startsWith("account-manager-v") && tag !== "latest") continue;
    const d = path.join(root, "download", tag);
    fs.mkdirSync(d, { recursive: true });
    const sums = [];
    for (const plat of PLATFORMS) {
      const p = path.join(d, `herdr-accounts-${plat}`);
      fs.writeFileSync(p, `#!/bin/sh\necho "herdr-accounts ${tag}"\n`, { mode: 0o755 });
      sums.push(`${sha256File(p)}  herdr-accounts-${plat}`);
    }
    fs.writeFileSync(path.join(d, "SHA256SUMS"), `${sums.join("\n")}\n`);
  }

  const { env, home } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const res = runInstaller(
    [
      "--releases-url",
      `file://${path.join(root, "releases.json")}`,
      "--download-url",
      `file://${path.join(root, "download")}`,
      "--cli-only",
    ],
    env,
  );
  assert.equal(res.status, 0, res.stderr);
  const ver = spawnSync(path.join(home, ".local", "bin", "herdr-accounts"), ["--version"], { env, encoding: "utf8" });
  assert.equal(ver.stdout.trim(), "herdr-accounts account-manager-v0.10.0");
});

test("install.sh fails cleanly when no account-manager release exists", (t) => {
  const root = makeTempDir("am-no-release-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "releases.json"), JSON.stringify([{ tag_name: "other-tool-v1.0.0" }]));

  const { env, home } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const res = runInstaller(
    ["--releases-url", `file://${path.join(root, "releases.json")}`, "--download-url", `file://${root}`, "--cli-only"],
    env,
  );
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /no account-manager release/);
  assert.equal(fs.existsSync(path.join(home, ".local", "bin", "herdr-accounts")), false);
});

test("install.sh rejects unsupported platform and suggests --from-source", (t) => {
  const release = fakeReleaseDir(t);
  const { env } = makeInstallEnv(t, { kernel: "FreeBSD", machine: "sparc64" });
  const res = runInstaller(["--base-url", `file://${release}`, "--cli-only"], env);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--from-source/);
});

test("install.sh supports --binary, --dir, --mod-only, --link, and --force", (t) => {
  const { env, home, root } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const customBin = path.join(root, "my-bin");
  fs.writeFileSync(customBin, '#!/bin/sh\necho "herdr-accounts custom-test"\n', { mode: 0o755 });
  const binDir = path.join(home, "custom-bin");
  const appHome = path.join(home, "custom-herdr");

  const res1 = runInstaller(["--binary", customBin, "--dir", binDir, "--app-home", appHome, "--link"], env);
  assert.equal(res1.status, 0, res1.stderr);

  const ver = spawnSync(path.join(binDir, "herdr-accounts"), ["--version"], { env, encoding: "utf8" });
  assert.equal(ver.stdout.trim(), "herdr-accounts custom-test");

  const modDst = path.join(appHome, "mods", "account-manager");
  assert.equal(fs.lstatSync(modDst).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(modDst), path.join(PIECE_DIR, "mods", "account-manager"));

  // Re-running --mod-only --link is idempotent.
  const res2 = runInstaller(["--mod-only", "--link", "--app-home", appHome], env);
  assert.equal(res2.status, 0, res2.stderr);
  assert.match(res2.stdout, /already up to date/);

  // Non-destructive copy without --force skips existing symlink; --force replaces with real dir.
  const res3 = runInstaller(["--mod-only", "--app-home", appHome], env);
  assert.equal(res3.status, 0);
  assert.match(res3.stderr, /skipping existing Herdr mod/);
  assert.equal(fs.lstatSync(modDst).isSymbolicLink(), true);

  const res4 = runInstaller(["--mod-only", "--force", "--app-home", appHome], env);
  assert.equal(res4.status, 0, res4.stderr);
  assert.equal(fs.lstatSync(modDst).isSymbolicLink(), false);
  assert.equal(fs.existsSync(path.join(modDst, "mod.json")), true);
});

test("install.sh --from-source builds local static Go binary", (t) => {
  const { env, home } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const dir = path.join(home, "bin");
  const res = runInstaller(["--from-source", "--version", "0.9.9", "--dir", dir, "--cli-only"], env);
  assert.equal(res.status, 0, res.stderr);
  const ver = spawnSync(path.join(dir, "herdr-accounts"), ["--version"], { env, encoding: "utf8" });
  assert.equal(ver.status, 0);
  assert.equal(ver.stdout.trim(), "herdr-accounts 0.9.9");
});

// `curl -fsSL <raw install.sh> | sh -s -- ...`: no checkout beside the script.
function runPiped(args, env, cwd) {
  return spawnSync("sh", ["-s", "--", ...args], { env, cwd, input: fs.readFileSync(INSTALLER), encoding: "utf8" });
}

// A source archive shaped like GitHub's tarball: <top>/account-manager/{cli,mods}.
function fakeSourceTarball(t) {
  const root = makeTempDir("am-src-tar-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const top = path.join(root, "stage", "owner-kit-abc1234");
  fs.cpSync(path.join(PIECE_DIR, "cli"), path.join(top, "account-manager", "cli"), { recursive: true });
  fs.cpSync(path.join(PIECE_DIR, "mods"), path.join(top, "account-manager", "mods"), { recursive: true });
  const tarPath = path.join(root, "source.tar.gz");
  const res = spawnSync("tar", ["-czf", tarPath, "-C", path.join(root, "stage"), "owner-kit-abc1234"], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  return tarPath;
}

test("piped install.sh installs the executable and says how to get the mod", (t) => {
  const release = fakeReleaseDir(t);
  const { env, home, root } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const res = runPiped(["--base-url", `file://${release}`], env, root);
  assert.equal(res.status, 0, res.stderr);
  const ver = spawnSync(path.join(home, ".local", "bin", "herdr-accounts"), ["--version"], { env, encoding: "utf8" });
  assert.equal(ver.stdout.trim(), "herdr-accounts linux-amd64");
  assert.equal(fs.existsSync(path.join(home, ".config", "herdr-app", "mods", "account-manager")), false);
  assert.match(res.stderr, /--from-source/);
});

test("piped install.sh --from-source builds from a downloaded source archive and installs the mod", (t) => {
  const tarball = fakeSourceTarball(t);
  const { env, home, root } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const res = runPiped(["--from-source", "--version", "0.9.8", "--source-url", `file://${tarball}`], env, root);
  assert.equal(res.status, 0, res.stderr);
  const ver = spawnSync(path.join(home, ".local", "bin", "herdr-accounts"), ["--version"], { env, encoding: "utf8" });
  assert.equal(ver.stdout.trim(), "herdr-accounts 0.9.8");
  const modDir = path.join(home, ".config", "herdr-app", "mods", "account-manager");
  assert.equal(fs.existsSync(path.join(modDir, "mod.json")), true);
  assert.equal(fs.lstatSync(modDir).isSymbolicLink(), false);
  // The archive was temporary, so no source path is recorded.
  assert.equal(fs.existsSync(path.join(home, ".config", "herdr-app", "data", "herdr-works", "account-manager", "source.json")), false);
});

test("install.sh names the tag and workflow when no release is published", (t) => {
  const root = makeTempDir("am-no-release-msg-");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "releases.json"), "[]");
  const { env } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const res = runInstaller(["--releases-url", `file://${path.join(root, "releases.json")}`, "--cli-only"], env);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /account-manager-v<x\.y\.z>/);
  assert.match(res.stderr, /account-manager-release\.yml/);
  assert.match(res.stderr, /--from-source/);
});

test("install.sh explains an unreadable release list", (t) => {
  const { env, root } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const res = runInstaller(["--releases-url", `file://${path.join(root, "missing.json")}`, "--cli-only"], env);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /may be private/);
  assert.match(res.stderr, /gh auth login/);
});

test("installing the mod from a checkout records the source path for one-click builds", (t) => {
  const { env, home, root } = makeInstallEnv(t, { kernel: "Linux", machine: "x86_64" });
  const customBin = path.join(root, "my-bin");
  fs.writeFileSync(customBin, '#!/bin/sh\necho "herdr-accounts custom"\n', { mode: 0o755 });
  const appHome = path.join(home, "app");
  const res = runInstaller(["--binary", customBin, "--app-home", appHome], env);
  assert.equal(res.status, 0, res.stderr);
  const meta = JSON.parse(fs.readFileSync(path.join(appHome, "data", "herdr-works", "account-manager", "source.json"), "utf8"));
  assert.equal(meta.sourceDir, path.join(PIECE_DIR, "cli"));
});

test("release workflow triggers only on account-manager-v* tags and passes --latest=false", () => {
  const src = fs.readFileSync(WORKFLOW, "utf8");
  assert.match(src, /"account-manager-v\*"/);
  assert.match(src, /--latest=false/);
  for (const line of src.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("--latest")) {
      assert.equal(trimmed, "--latest=false");
    }
  }
});
