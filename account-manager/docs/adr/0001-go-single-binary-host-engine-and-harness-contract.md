# Go single-binary host engine behind a Harness-extensible contract

This repository's default rule is to ship plain, readable JavaScript, with standalone host executables treated as narrow, separately justified exceptions. Account Manager makes such an exception: all host-side profile provisioning, credential lookup, quota probing, and launch routing live in a single static, cgo-free Go executable (`herdr-accounts`), while the Herdr mod (`mods/account-manager/`) stays a thin plain-JS front-end calling `herdr.exec(..., { on: machine })`.

The deciding constraint is that routing must work **outside Herdr**. The Shell Hook, the PATH Shim, and `herdr-accounts run` are invoked by a user's shell, an IDE plugin, or a subprocess on the target Machine, often when no Herdr window exists. That requires an installed executable on every Machine; a mod cannot be that executable. (A mod could perform the file operations themselves by shelling out through `exec("sh", ..., { on })`, so the `fs/promises` sandbox gaps — no `symlink`, `chmod`, `rename`, `stat`, no remote access — are a convenience argument, not the decisive one.) Given that an executable must exist, its runtime matters: clean macOS machines do not ship a working `python3` (invoking `/usr/bin/python3` triggers an Xcode Command Line Tools prompt), minimal Linux containers omit Python and Node, and native Claude Code binaries no longer guarantee Node.js on the host. A static Go binary removes every target-host runtime dependency and keeps OAuth tokens strictly inside process memory during quota probes.

**Extensibility is reserved in the external contracts, not in internal interfaces.** Every CLI flag and JSON envelope is parameterized by **Harness** (`--harness`, `harnesses.<id>`) and **Account kind** (`kind` + per-Account `capabilities`), the Active Pointer stores an opaque Account id, the Shell Hook and PATH Shim delegate to `herdr-accounts run --active` instead of encoding Claude-specific launch logic, and the `shared()` bridge carries the same `kind`/`capabilities` fields. These are the surfaces that users' rc files, recorded fixtures, the mod, and other mods depend on, so they must not change when a second Harness or Account kind arrives.

Inside the binary, v1 ships one concrete `internal/claude` package with one internal launch seam (`LaunchSpec { Binary, Args, SetEnv, UnsetEnv }`) so that `run` never hardcodes `CLAUDE_CONFIG_DIR`. A generic `Harness` Go interface is **not** introduced in v1: with a single implementation its method set would be shaped by Claude (`ShellInit`, `InstallShim`, `ProbeQuota`) and would likely be wrong for Codex or Antigravity. It is extracted when the second Harness is implemented; because it is internal, that refactor breaks nothing external.

Each Harness owns its native profile root (Claude defaults to `~/.claude-profiles/`, preserving compatibility with existing profiles and keeping `CLAUDE_CONFIG_DIR` paths short for macOS Keychain hashes) rather than forcing unrelated Harnesses into one shared layout.

## Considered Options

- **Single-file Python 3 CLI** (rejected): human-readable and zero build pipeline, but triggers Xcode CLT prompts on fresh macOS machines and fails in minimal Linux containers without `python3`.
- **Single-file Node.js ESM CLI** (rejected): matches the kit's JS policy, but macOS lacks Node by default and version managers (`nvm`, `fnm`, `mise`) often keep `node` off non-interactive `PATH`.
- **Mod-only implementation shelling out via `exec("sh", ...)`** (rejected): works while Herdr is running, but leaves the Shell Hook, PATH Shim, and non-Herdr launches without an executable to delegate to.
- **Claude-specific piece and schema (`claude-accounts` / `herdr-claude`)** (rejected): forces a breaking rename and schema migration as soon as Codex or Antigravity multi-account support is added.
- **Wide `Harness` Go interface and per-kind adapter registry in v1** (rejected): speculative abstraction over one implementation; reserves nothing the external contracts do not already reserve.

## Consequences

- `account-manager/cli/` holds the auditable Go source and ships prebuilt macOS (`arm64`, `amd64`) and Linux (`amd64`, `arm64`) binaries with `SHA256SUMS` via a dedicated release workflow (`account-manager-v*`, `--latest=false`) and `account-manager/install.sh`.
- The kit-wide source policy must list this exception explicitly when the CLI lands: the "Auditable ES module source" exceptions in `AGENTS.md` / `CLAUDE.md` gain an `account-manager/` entry pointing to this ADR, and `.github/workflows/check.yml` runs `go test ./...` for `account-manager/cli`.
- Both humans/coding agents and the Herdr mod use the exact same `herdr-accounts --json` contract and exit codes, plus `herdr-accounts --skill`.
- Adding a second Harness (such as Codex via `CODEX_HOME` or Antigravity via `ANTIGRAVITY_APP_DATA_DIR`) means adding its package, extracting the shared `Harness` interface from two real implementations, and registering both — with zero breaking changes to the CLI envelope, Active Pointer, rc-file snippets, mod architecture, or `shared()` bridge.
- Adding non-OAuth Account kinds inside an existing Harness (third-party API endpoints, or external launcher profiles such as Magpie) means returning a different `LaunchSpec` and `capabilities` for those Accounts, with zero breaking changes to routing, JSON schema, or mod card views.
- While only one Harness is registered in v1, the mod omits a redundant Harness filter strip and reveals it automatically once two or more Harnesses are present.
