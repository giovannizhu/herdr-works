# 0004 — Dual-Port Remote Multi-Machine Architecture

## Context

Herdr developers routinely work inside Spaces backed by remote Linux SSH machines (`herdr.machines()` / `hc machine ls --json`) while running the Herdr desktop app on macOS, Linux, or Windows 11. In v1, `status-bar-editor` used a single `HostPorts` adapter bound to `herdr.home()` and `herdr.appHome()`, which meant:

1. **No remote Target inspection or Apply**: Global configs (`~/.claude/settings.json`, `~/.gemini/antigravity-cli/settings.json`, `~/.codex/config.toml`, `~/.pi/agent/extensions/herdr-status-bar.js`) on remote SSH machines could not be inspected, patched, or tested with **Run Real Test**.
2. **Mixed storage vs execution ownership**: User **Snapshots** are portable layouts meant to be reused across machines, and **Target Backups** (`original.json` + rolling `history/`) must survive even when a remote SSH machine is temporarily unreachable or needs re-authentication. Storing backups only on the remote host would make them unreadable whenever SSH is offline, while storing the active `runner.mjs` and `spec.json` only on the local desktop would make them unreachable to remote Claude Code, Antigravity, and Pi processes.
3. **Cross-platform host & command-line limits**:
   - Remote Linux hosts do not expose local `fs/promises` handles to the desktop mod and often install `node` in Linux-specific locations (`~/.local/bin`, `/snap/bin`, Nix profiles).
   - On Windows desktop hosts targeting remote SSH machines, `herdr.exec(..., { on: machine })` spawns `hc.exe` through `CreateProcessW` (32,767-char hard cap; `cmd.exe` cap 8,191 chars). Passing full generated bundles (`runner.mjs` ~53 KB, `herdr-status-bar.js` ~41 KB) and full `expected` content directly as `sh -c` argv triggers Windows `os error 206` (`ERROR_FILENAME_EXCED_RANGE`).
   - Native Windows 11 local hosts (`This computer`) have no POSIX `sh`, `mkdir -p`, or `rm -f` by default, use drive/backslash paths (`C:\Users\alice`), and expose `where.exe` and Windows PowerShell 5.1 (`powershell.exe`).

## Decision

Split I/O responsibilities cleanly into two explicit port boundaries — **`targetPorts`** (per-machine execution and Target config I/O) and **`localStoragePorts`** (always-local persistence under `herdr.appHome()`) — coordinated by `core/machines.js` and `core/controller.js`:

1. **Machine Discovery & Default Selection (`core/machines.js`)**:
   - Merge live `herdr.machines()` (`layout: "loading" | "ready" | "unavailable"`) with `hc machine ls --json` (`state: "connected" | "needs_login" | "unreachable"`, `target`, `via`, `why`, `temporary`).
   - Always filter out ephemeral entries (`!m.temporary`).
   - Always place Local (`id: null`, label `"This computer"`) first. Default the active machine to the active Herdr Space's machine (`resolveDefaultMachine(spaces, machines)`) when present, otherwise Local.

2. **`targetPorts` — Active Target Machine (`host-ports.js`, `core/host-scripts.js`)**:
   - Zero-arg `createHostPorts()` remains 100% backward-compatible for local operation.
   - For a remote machine (`machine !== null`), every `readTextFile` and `exec` call passes `{ on: machine }`:
     - **Home & runtime bundle path**: Resolves and caches `remoteHome` once via `REMOTE_HOME_SCRIPT` (`printf %s "$HOME"`). Deploys the remote runtime bundle to:
       ```text
       ${remoteHome}/.config/herdr-app/data/herdr-works/status-bar-editor/
       ├── spec.json
       └── runtime/
           └── runner.mjs
       ```
       This exact suffix preserves `MANAGED_RUNNER_NEEDLE` (`herdr-works/status-bar-editor/runtime/runner.mjs`) for Adoption State detection and matches Pi's built-in `resolveSpecPath()` fallback (`~/.config/herdr-app/data/herdr-works/status-bar-editor/spec.json`).
     - **Chunked Base64 + SHA-256 atomic writes (`execPosixCasWrite`)**: Remote (and POSIX outside-`appHome()`) `writeTextFile` never passes full `expected` content in argv. Instead, it computes a pure-JS FIPS 180-4 SHA-256 digest and exact UTF-8 byte length of `expected`, and encodes `text` into Base64 chunks sliced at raw UTF-8 byte multiples of 3 (`CAS_CHUNK_RAW_BYTES = 4500` raw bytes → `6,000` pure ASCII Base64 chars), keeping every `exec` command line strictly under `8,000` chars (safely below both Windows `cmd.exe`'s 8,191-char limit and `CreateProcessW`'s 32,767-char limit). Payloads `<= 4,500` bytes use a single-shot `sh -c` fast path; larger payloads (`runner.mjs`, `herdr-status-bar.js`, up to `MAX_CAS_PAYLOAD_BYTES = 1 MiB`) stage a unique `${filePath}.sbe.tmp.<nonce>` file under `umask 077`, append chunks `1..N-1`, and run an atomic commit step verifying byte length + SHA-256 (exiting `3` on CAS conflict), preserving permissions (`0600` for Antigravity `settings.json`, `0644` default), and moving into place via `mv -f` with best-effort temp cleanup on any failure. The Base64 decoder probes once with `printf 'QQ=='` across `base64 -d`, `base64 -D`, `openssl base64 -d -A`, `python3`, and `node` before writing; the SHA-256 check probes `sha256sum`, `shasum -a 256`, `openssl dgst -sha256 -r`, `python3`, and `node`.
     - **Native Windows 11 local host support (`execWindowsCasWrite`, `host-ports.js`, `core/adapters/{shared,claude,antigravity}.js`, `core/real-test.js`)**:
       - `host-ports.js` detects local platform via `"os"` (`os.platform()`) with fallback to `herdr.window()?.platform`, exposing `platform: "win32"` on Windows local ports while keeping remote SSH ports at `platform: "posix"`.
       - Outside-`appHome()` writes, `mkdir`, and `unlink` fallbacks on Windows invoke `powershell.exe -NoProfile -NonInteractive -Command` with UTF-8 Base64-encoded file paths (injection-safe for spaces, quotes, `$`, `&`, `;`, and CJK usernames), using the same `4,500`-byte chunked Base64 + SHA-256 CAS protocol, UTF-8 without BOM (`WriteAllBytes` / `FileStream` `Append`), atomic `[System.IO.File]::Replace` / `Move`, exit `3` on conflict, and temp cleanup on error.
       - Runtime discovery on Windows (`resolveNodeRuntime`) probes `where.exe node` (preferring `.exe` over extensionless shims) and `where.exe bun` first, then falls back to `WINDOWS_RUNTIME_LOOKUP_SCRIPT` in PowerShell across `Get-Command` and standard Windows Node/Bun install directories (`ProgramFiles\nodejs`, `ProgramFiles(x86)\nodejs`, `LOCALAPPDATA\Programs\nodejs`, `NVM_SYMLINK`, `C:\nvm4w`, `APPDATA\nvm`, Volta, fnm, Scoop, mise, `.bun\bin`).
       - `quoteShellPath` normalizes Windows drive paths from `\` to `/` and wraps them in `"..."` (escaping only `"`), keeping Claude Code's `statusLine.command` safe with spaces under Git Bash on Windows while matching `MANAGED_RUNNER_NEEDLE`. Antigravity CLI (`agy`) on Windows instead runs `statusLine.command` via Go's `exec.Command("cmd", "/c", command)`, where Go's `syscall.EscapeArg` escapes every inner `"` to `\"` and wraps the command in outer quotes; `cmd /c` Rule 2 then strips the outer quotes and passes literal `\"...\"` to `cmd.exe` (which does not unescape `\"` and treats unquoted `/` as a switch delimiter). Therefore `core/adapters/antigravity.js` deploys a minimal CRLF UTF-8 (no BOM) `runtime/antigravity.cmd` batch launcher alongside `runner.mjs` (`"<node.exe>" "%~dp0runner.mjs" --agent=antigravity`, substituting `%USERPROFILE%` when a non-ASCII runtime path resides under the user home and escaping `%` -> `%%`) and writes its quote-free, pure-backslash path to `settings.json` while classifying both `MANAGED_RUNNER_NEEDLE` and `ANTIGRAVITY_WINDOWS_CMD_NEEDLE` as managed. Path utilities (`stripTrailingSlash`, `dirnameOf`, `contractHomePath`, `formatPath`, `shortDirName`) handle both `/` and `\`.
       - Windows **Run Real Test** for Claude and Antigravity avoids `sh` by writing a tiny ephemeral `.test-runner-harness.mjs` (cleaned up in `finally`) that spawns `process.execPath` with `COLUMNS` and pipes the mock payload to `stdin`.
     - **Remote directory listing (`REMOTE_READDIR_SCRIPT`)**: Lists immediate children of `$1` as `D\t<name>` / `F\t<name>` (exiting `0` if absent) so Pi's competing `setFooter` collision scan works identically over SSH.
     - **Linux Node discovery**: Expands `RUNTIME_LOOKUP_SCRIPT` (`core/adapters/claude.js`) with `$HOME/.local/bin/node`, `/snap/bin/node`, `$HOME/.nix-profile/bin/node`, and `/nix/var/nix/profiles/default/bin/node`.
     - **Remote Real Test**: `core/real-test.js` runs on `targetPorts`, verifying the actual remote Node binary and remote `runner.mjs`.

3. **`localStoragePorts` — Always-Local Snapshots & Host-Scoped Backups (`host-ports.js`, `core/backups.js`)**:
   - Always reads and writes on the local desktop host under `${appHome()}/data/herdr-works/status-bar-editor/`:
     ```text
     ${appHome()}/data/herdr-works/status-bar-editor/
     ├── spec.json                                 # Local active Status Spec
     ├── runtime/runner.mjs                        # Local Managed Runner
     ├── runtime/antigravity.cmd                   # Windows local Antigravity CLI launcher (CRLF, no BOM)
     ├── snapshots/                                # Global across all machines
     │   ├── index.json
     │   └── <id>.json
     ├── backups/<target>/                         # Local host Target Backups (v1 path preserved)
     │   ├── original.json
     │   └── history/<timestamp>.json
     └── hosts/<slug>/backups/<target>/            # Remote host Target Backups
         ├── original.json
         └── history/<timestamp>.json
     ```
   - `sanitizeHostSlug(machineId)` produces a deterministic, filesystem-safe directory slug (rejecting `..`, path separators, and control characters, hashing long or ambiguous names cleanly).
   - Keeping local backups at `backups/<target>/` guarantees zero migration friction for existing v1 users.

4. **Offline, `needs_login`, and Machine-Switch Race Safety (`core/controller.js`)**:
   - Each `switchMachine(machineId)` increments a monotonic hydration sequence token; stale async responses from an earlier machine never overwrite the active view.
   - When a remote machine is `unreachable`, `needs_login`, or `loading`, the controller blocks remote writes (`Apply`, `Restore`, `Reset`), `Run Real Test`, and remote `Refresh`, surfaces a clear status/error state, and still loads that host's local Target Backups and global Snapshots read-only.

## Consequences

- Users can author a layout once (or load any named Snapshot) and apply it cleanly to both their local computer and any connected Herdr SSH machine with identical atomic CAS guarantees and unified diff previews.
- Remote host backups remain safely stored and inspectable on the local desktop even when an SSH machine is offline or awaiting authentication.
- Single-port callers (`createController(ports)`) and existing v1 local backups (`backups/<target>/`) stay 100% backward-compatible with zero breaking changes.
- Chunked Base64 + SHA-256 CAS writes keep every `exec` invocation below `8,000` chars (avoiding Windows `os error 206` over SSH) and support payloads up to `1 MiB` (`MAX_CAS_PAYLOAD_BYTES`, matching `herdr.readTextFile`), covering the full `runner.mjs` (~53 KB) and `herdr-status-bar.js` (~41 KB) bundles with room to spare.
- Local Windows 11 hosts work end-to-end (Apply, Restore, Reset, Run Real Test, path rendering) without requiring WSL, Git Bash, or POSIX `sh`.
