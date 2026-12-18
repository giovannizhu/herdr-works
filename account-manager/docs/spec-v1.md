# Account Manager v1 — System Architecture & Specification

Status: Approved direction (UI Variant A — Switchboard Cards)  
Piece: `account-manager/` · Mod: `mods/account-manager/` · CLI: `herdr-accounts`  
Vocabulary: [`GLOSSARY.md`](../GLOSSARY.md) · Decisions: [`docs/adr/0001..0004`](adr/) · UI Direction: [`docs/ui-brief.md`](ui-brief.md)

---

## 1. Goals & Scope Boundary

### v1 (In Scope)
- **Multi-Machine Account management**: inspect, create, sync, switch Active Pointer, and safely remove Managed Profiles on the local Machine and any ready remote `herdr-core` Machine via `herdr.exec(..., { on: machine })`.
- **Claude Code Harness (first Harness)**: full `CLAUDE_CONFIG_DIR` isolation with conservative Tiered Sharing, three-way `settings.json` digest merge, `.claude.json` allowlist merge, macOS Keychain SHA-256 support, and Linux `.credentials.json` support.
- **Demand-gated, zero-leakage Quota Snapshots**: side-by-side `5h` and `7d` utilization bars, reset countdowns, plan tiers, and least-used Account hints while the panel is visible (4-minute TTL, 10-minute 429 backoff, manual-only toggle).
- **Deterministic launch & built-in Sign-in Terminal**: one-click `New Tab` for any signed-in Account (explicit `argv`, does not change the Active Pointer) and one-click `Sign in…` via `tab.new` with automatic post-login panel refresh.
- **Routing modes & Routing Health**: recommended Shell Hook (`shell-init` for Bash/Zsh/Fish), opt-in PATH Shim (`shim install|uninstall`), and live shadow detection (for example when `mise` or Homebrew prepends ahead of an installed shim).
- **Harness- and Account-kind-extensible contract from Day 1** (reserved in external contracts, not internal Go interfaces — ADR 0001): `--harness` CLI flag, `harnesses.<id>` JSON envelope, explicit `Account.kind` (`"oauth-profile"` in v1) + per-Account `capabilities`, opaque-id Active Pointer, thin-delegator routing (`run --active`), the internal `LaunchSpec { Binary, Args, SetEnv, UnsetEnv }` seam, and sanitized `shared("herdr-works.account-manager.state")` bridge.
- **Arbor locator fallback** (small change in `arbor/`, ADR 0002): Arbor's Claude session locator also checks `~/.claude-profiles/*/home/sessions/<pid>.json`, so Managed Profile sessions keep Peek, Context/Cost, and Restart in Arbor from v1.

### v2 (Explicitly Deferred, Interface Reserved in v1)

> **Status (shipped):** four of these items now ship, in a different shape than reserved here. Magpie Presets arrive as **Magpie Links** (`kind: "magpie-link"`), resolved live at each launch instead of through an external runner ([ADR 0005](adr/0005-magpie-link-live-resolution-read-only-boundary.md)). Third-party endpoints arrive as **API Endpoint Accounts** (`kind: "api-endpoint"`) with the key on stdin or in an environment variable. In-place Switch & Resume ships as Arbor's Session menu: `Restart agent` resumes the same session in the same tab under its own Account, and `Restart with account ▸` resumes it under another one, each checked first with `run --check`; Arbor's Pane Header badge reads the shared state too. A Switch Suggestion is computed by the engine; nothing switches automatically. History isolation, `promote`, and other Harnesses stay deferred. [`RECIPE.md`](../RECIPE.md) describes the shipped behavior.
- **Additional Account kinds inside a Harness** (no UI options or adapters implemented in v1, system boundaries reserved):
  - **Third-party API endpoints (`api-endpoint`)**: custom base URL / API key / proxy profiles that inject their own auth environment via `LaunchSpec` and report `canSignIn: false` / `quota.status: "unsupported"` (or custom billing probes).
  - **Local external launcher profiles (`external-profile`, e.g., Magpie)**: profiles managed and launched via an external runner binary/args (such as `magpie claude run ...`) whose lifecycle is read-only/external (`canSync: false`, `canRemove: false`) yet seamlessly selectable as Active Pointer or launched via `New Tab`.
- **In-place Switch & Resume**: gracefully stop a live Claude process in a pane and resume the same `sessionId` under another Account inside the same pane/tab.
- **Arbor optional integration**:
  - Consume `shared("herdr-works.account-manager.state")` in Arbor's Account Usage popup, Pane Header account badge, and Session menu (`Restart with account ▸`); Arbor's own `account-usage-collector.js` stays as the fallback only when Account Manager state is absent or stale, so the Default Account is not probed twice (ADR 0004).
- **Per-profile history isolation**: `profile.json` `history: "isolated"` (field reserved and written in v1; only `"shared"` implemented).
- **Back-promotion (`promote`)**: explicit CLI/UI flow to promote MCP servers or settings edited inside a Managed Profile back into the Default Account.
- **Additional Harnesses**: Codex (`CODEX_HOME`, `--no-daemon`, `wham/usage`) and Antigravity (`ANTIGRAVITY_APP_DATA_DIR`, `agy usage --json`).

---

## 2. Repository & Package Layout

```text
account-manager/
├── GLOSSARY.md
├── RECIPE.md                          # 6-section rebuild brief & complete audit disclosure (created at impl)
├── preview.png                        # Verified macOS Retina screenshot (created at verification)
├── install.sh                         # Downloads herdr-accounts-<os>-<arch> + SHA256SUMS verification
├── docs/
│   ├── adr/
│   │   ├── 0001-go-single-binary-host-engine-and-harness-contract.md
│   │   ├── 0002-isolated-claude-config-dir-and-conservative-tiered-sharing.md
│   │   ├── 0003-shell-hook-default-routing-with-optional-shim.md
│   │   └── 0004-zero-leakage-quota-probing-and-shared-bridge.md
│   ├── spec-v1.md
│   └── ui-brief.md
├── cli/                               # Static cgo-free Go executable (`herdr-accounts`)
│   ├── go.mod
│   ├── cmd/herdr-accounts/main.go
│   ├── internal/
│   │   ├── apperr/                    # Fixed exit codes & structured JSON error envelope
│   │   ├── cli/                       # Flag/subcommand parsing, --json, --version, --skill
│   │   ├── fsutil/                    # Atomic temp-file write + fsync + chmod + safe symlink removal
│   │   ├── launch/                    # LaunchSpec type + syscall.Exec runner (the only cross-kind seam in v1)
│   │   ├── claude/                    # Concrete Claude Code implementation (no generic Harness interface in v1)
│   │   │   ├── paths.go               # Normalized abs path (no trailing slash), overlap & escape guards
│   │   │   ├── sharing.go             # Allowlist Tiered Sharing, `unshared` report, CLAUDE.md @import
│   │   │   ├── syncstate.go           # sync-state.json digests, flock, digest re-check before rename
│   │   │   ├── settings.go            # Three-way top-level key merge with `overwritten` report
│   │   │   ├── state.go               # .claude.json per-field merge (union / per-server three-way / private)
│   │   │   ├── keychain.go            # macOS security CLI (sha256[:8]) read + delete, Linux .credentials.json
│   │   │   ├── quota.go               # expiresAt pre-check, HTTPS GET /api/oauth/usage, window normalizer
│   │   │   ├── sessions.go            # Private sessions/<pid>.json scanner + PID liveness filter
│   │   │   ├── routing.go             # Active Pointer (opaque id), shell-init templates, PATH Shim, Routing Health
│   │   │   └── launch.go              # Builds the oauth-profile LaunchSpec & auth-env sanitization
│   │   └── platform/                  # OS detection & real binary PATH resolution
│   └── e2e/                           # Black-box CLI tests (fake HOME, mock OAuth server, real symlinks)
├── mods/account-manager/              # Plain ES module GPUI mod
│   ├── mod.json
│   ├── main.js                        # View shell + cold-start-safe startLiveRuntime(cx) (<= 800 lines)
│   ├── views/
│   │   ├── header.js                  # Tabs, Machine Selector, Refresh indicator
│   │   ├── accounts-view.js           # Account cards, quota meters, create bar, empty/missing-CLI states
│   │   └── routing-view.js            # Routing Health, shell-init copy, shim controls, quota policy toggle
│   └── core/                          # Zero GPUI / herdr imports (tested by node --test)
│       ├── contract.js                # Parse herdr-accounts JSON, build CLI argv, map exit codes
│       ├── model.js                   # View-model state machine, TTL/429 cache, confirm guard, recommendations
│       ├── launch.js                  # tab.new / space.new & Sign-in Terminal dispatch planning
│       ├── quota-format.js            # Used-% clamping, critical threshold (>=85%), reset countdowns
│       └── shared-bridge.js           # Sanitized `herdr-works.account-manager.state` serializer & diff check
├── scripts/release.sh                 # Reproducible macOS (arm64/amd64) + Linux (amd64/arm64) + SHA256SUMS
└── tests/                             # node --test against recorded real herdr-accounts JSON fixtures
```

---

## 3. Go Host Engine (`herdr-accounts`) Specification

### 3.1 Internal Types (v1)

v1 has one concrete `internal/claude` package and **no** generic `Harness` Go interface (ADR 0001). The types below are the JSON-facing shapes plus the one internal launch seam. When a second Harness lands, the interface is extracted from two real implementations; the JSON contracts in §3.3 do not change.

```go
type Capabilities struct {
    Quota        bool `json:"quota"`
    ShellInit    bool `json:"shellInit"`
    Shim         bool `json:"shim"`
    LoginPTY     bool `json:"loginPty"`
    LiveSessions bool `json:"liveSessions"`
}

type AccountCapabilities struct {
    CanSetDefault bool `json:"canSetDefault"`
    CanLaunchTab  bool `json:"canLaunchTab"`
    CanSignIn     bool `json:"canSignIn"`
    CanSync       bool `json:"canSync"`
    CanRemove     bool `json:"canRemove"`
    CanProbeQuota bool `json:"canProbeQuota"`
}

// LaunchSpec is completely command-agnostic so oauth-profile, future api-endpoint,
// and future external-profile (e.g. Magpie) Accounts all execute through one runner.
type LaunchSpec struct {
    Binary   string            // Executable to syscall.Exec (real harness binary or external runner)
    Args     []string          // Full argv passed to Binary (excluding argv[0])
    SetEnv   map[string]string // Environment variables to set
    UnsetEnv []string          // Environment variables to strip before exec
}

// SyncResult is returned by create/sync and by run when it performs a full sync.
type SyncResult struct {
    Account     string   `json:"account"`
    Linked      []string `json:"linked"`      // allowlisted entries (re)linked or copied
    Unshared    []string `json:"unshared"`    // top-level ~/.claude entries not on any allowlist
    Overwritten []string `json:"overwritten"` // keys / MCP server names where the Default Account won a conflict
    Deferred    string   `json:"deferred"`    // "" or "live_session" (.claude.json merge skipped)
}
```

### 3.2 CLI Subcommands & Exit Codes

All subcommands accept `--harness <id>` / `-H <id>` (defaults to `claude` in v1; `status` and `quota` return all registered Harnesses when `--harness` is omitted) and `--json` for machine output.

| Command | Behavior |
| :--- | :--- |
| `herdr-accounts status [--harness <id>] [--json]` | Zero-network snapshot of platform, Active Pointer, Routing Health, Accounts, login metadata, sync state, and Live Sessions. |
| `herdr-accounts create [--harness <id>] <name> [--json]` | Validates `<name>`, provisions isolated Managed Profile via Tiered Sharing, writes `profile.json` last. |
| `herdr-accounts sync [--harness <id>] [<name> \| --all] [--json]` | Re-applies idempotent allowlist Tiered Sharing from Default Account under the profile's `flock`, preserving profile-side edits per ADR 0002 merge rules; returns `SyncResult` (`unshared`, `overwritten`, `deferred: "live_session"` when the `.claude.json` merge was skipped). |
| `herdr-accounts use [--harness <id>] <name \| default> [--json]` | Atomically writes the Account id to the Active Pointer (`0600`). Provisions `<name>` first if absent. `default` deletes the pointer file. |
| `herdr-accounts run [--harness <id>] (--active \| <name \| default>) [--sync \| --no-sync] [--keep-auth-env] -- [args...]` | Resolves `--active` from the Active Pointer (or explicit target) and builds a `LaunchSpec` (for `oauth-profile`: auth-env stripping, normalized `CLAUDE_CONFIG_DIR` + injection marker), then `syscall.Exec`s `LaunchSpec.Binary`. **No full sync by default** (ADR 0003): it only re-creates missing allowlisted symlinks, and runs a full sync when Default Account digests changed and the profile has no Live Session. `--sync` forces a full sync; `--no-sync` skips everything. |
| `herdr-accounts remove [--harness <id>] <name> --yes [--force] [--keep-keychain] [--json]` | Verifies `profile.json` ownership and path containment; refuses with `profile_in_use` (exit `2`) while the profile has a Live Session unless `--force`; clears Active Pointer if pointing to `<name>`; removes symlinks without traversing targets; deletes the profile directory; **deletes the macOS Keychain item by default** (`--keep-keychain` opts out). Refuses without `--yes`. |
| `herdr-accounts quota [--harness <id>] [<name> \| --all] [--json]` | Reads OAuth access tokens strictly inside Go memory, calls the Harness usage endpoint with 6s timeout per Account (bounded concurrency), returns sanitized percentages and reset timestamps. |
| `herdr-accounts routing status [--harness <id>] [--json]` | Inspects Active Pointer, installed PATH Shim, user login shell rc hook presence, and resolved binary path; flags `PATH` shadowing. |
| `herdr-accounts routing shell-init [--harness <id>] [--shell bash\|zsh\|fish]` | Prints the Shell Hook snippet for the chosen shell (auto-detecting `$SHELL` if omitted). |
| `herdr-accounts routing shim install\|uninstall [--harness <id>] [--dir <path>] [--json]` | Writes or removes the recursion-safe PATH Shim wrapper (default dir: `~/.claude-profiles/bin` for Claude) and reports whether that dir currently precedes the real binary in `PATH`. |
| `herdr-accounts --version` / `herdr-accounts --skill` | Prints semantic version or the full agent usage manual. |

**Fixed Exit Codes** (consistent across CLI and mod):
- `0`: success
- `1`: unexpected runtime / I/O / exec error
- `2`: invalid argument, invalid profile name, ownership check failure, profile in use (`remove` without `--force`), or corrupt JSON in source/profile
- `3`: Account not signed in (for operations requiring authentication)
- `4`: upstream rate-limited (HTTP `429`) when probing a single Account (multi-account `quota --all --json` exits `0` and marks individual rate-limited Accounts in JSON so healthy Accounts still render)
- `5`: Routing Health check failed (installed shim or hook is shadowed)
- `6`: routed launch refused (`run --active`, so also the Shell Hook and PATH Shim) because the non-empty Active Pointer names no launchable Account (`pointer_unresolved`); never falls back to the Default Account
- `7` / `8` / `9`: Magpie Link launch refused because Magpie's gateway is not running (`magpie_gateway_unreachable`), its Preset is gone or the Preset store is unreadable (`magpie_preset_missing`), or Magpie's Claude launch settings are missing (`magpie_launch_settings_missing`); never falls back to the Default Account and never starts Magpie (ADR 0005)

### 3.3 JSON Output Contracts (`schemaVersion: 1`)

#### `status --json`
```json
{
  "schemaVersion": 1,
  "cliVersion": "0.1.0",
  "platform": "macos",
  "harnesses": {
    "claude": {
      "id": "claude",
      "displayName": "Claude Code",
      "installed": true,
      "binaryPath": "/Users/dev/.local/share/mise/installs/claude/latest/claude",
      "defaultHome": "/Users/dev/.claude",
      "profilesRoot": "/Users/dev/.claude-profiles",
      "pointerPath": "/Users/dev/.claude-profiles/selected",
      "activeAccount": "acc2",
      "activePointer": { "state": "ok", "value": "acc2", "detail": "" },
      "capabilities": {
        "quota": true,
        "shellInit": true,
        "shim": true,
        "loginPty": true,
        "liveSessions": true
      },
      "routing": {
        "mode": "shell-init",
        "healthy": true,
        "shell": "zsh",
        "shellHookDetected": true,
        "shimInstalled": false,
        "shimPath": "/Users/dev/.claude-profiles/bin/claude",
        "resolvedCommand": "/Users/dev/.local/share/mise/installs/claude/latest/claude",
        "warningCode": null,
        "warningDetail": null
      },
      "accounts": [
        {
          "id": "default",
          "kind": "oauth-profile",
          "isDefault": true,
          "status": "ready",
          "configDir": "/Users/dev/.claude",
          "loggedIn": true,
          "credentialSource": "keychain",
          "email": "primary@example.com",
          "org": "Personal",
          "plan": "Max 20x",
          "identitySubtitle": "primary@example.com · Personal",
          "syncState": "source",
          "capabilities": {
            "canSetDefault": true,
            "canLaunchTab": true,
            "canSignIn": false,
            "canSync": false,
            "canRemove": false,
            "canProbeQuota": true
          },
          "liveSessions": [
            { "pid": 41820, "sessionId": "0195b8c0-...", "cwd": "/Users/dev/work/app" }
          ]
        },
        {
          "id": "acc2",
          "kind": "oauth-profile",
          "isDefault": false,
          "status": "ready",
          "configDir": "/Users/dev/.claude-profiles/acc2/home",
          "loggedIn": true,
          "credentialSource": "keychain",
          "email": "backup@example.com",
          "org": "Team",
          "plan": "Pro",
          "identitySubtitle": "backup@example.com · Team",
          "syncState": "synced",
          "capabilities": {
            "canSetDefault": true,
            "canLaunchTab": true,
            "canSignIn": true,
            "canSync": true,
            "canRemove": true,
            "canProbeQuota": true
          },
          "liveSessions": []
        }
      ]
    }
  }
}
```

#### `quota --json`
```json
{
  "schemaVersion": 1,
  "fetchedAt": 1733800000000,
  "harnesses": {
    "claude": {
      "accounts": [
        {
          "id": "default",
          "status": "ok",
          "plan": "Max 20x",
          "windows": [
            { "id": "5h", "label": "5h", "usedPct": 91, "resetsAt": 1733806400000 },
            { "id": "7d", "label": "7d", "usedPct": 44, "resetsAt": 1734318000000 }
          ],
          "retryAfterMs": null,
          "errorCode": null
        },
        {
          "id": "acc2",
          "status": "rate_limited",
          "plan": "Pro",
          "windows": [],
          "retryAfterMs": 600000,
          "errorCode": "http_429"
        }
      ]
    }
  }
}
```
Possible per-account `status` values: `"ok" | "stale" | "unsupported" | "unavailable" | "rate_limited" | "error"`. `"stale"` means the stored access token is past `expiresAt` and no request was sent; the Account is still signed in and Claude Code refreshes the token on its next start (UI: "Start a session to refresh", not `Sign in…`). `"unsupported"` distinguishes non-metered Account kinds such as external profiles or opaque API endpoints from `"unavailable"`, which means no credential exists or a not-yet-expired token was rejected (`401`/`403`).

#### Structured Error Envelope (stderr or stdout on non-zero exit with `--json`)
```json
{
  "schemaVersion": 1,
  "error": {
    "code": "ownership_mismatch",
    "message": "Ownership marker failed validation for profile 'acc2'.",
    "exitCode": 2
  }
}
```

---

## 4. Claude Code Harness Details

### 4.1 Path Normalization, Validation & Ownership
- **Profile name rule**: `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`, forbidding reserved names `default`, `selected`, and `bin`.
- **Root resolution**: `$HERDR_ACCOUNTS_CLAUDE_ROOT`, else `$CLAUDE_PROFILES_ROOT`, else `~/.claude-profiles` (mode `0700`).
- **Path normalization**: clean absolute path with symlinks resolved and **no trailing slash** (critical for macOS Keychain SHA-256 compatibility).
- **Safety guards**:
  - Refuse if profile dir or `home` escapes `profilesRoot`.
  - Refuse if `home` equals, contains, or is inside `~/.claude` or `~/.config/claude`.
- **Ownership marker (`<root>/<name>/profile.json`, `0600`)**:
  - Format: `{"version":1,"kind":"oauth-profile","accountId":"<name>","runtime":"host","history":"shared"}` (backward-compatible with pre-existing profiles whose `profile.json` omits `"kind"` or `"history"`, which default to `"oauth-profile"` and `"shared"`). `history: "isolated"` is reserved; v1 refuses it with exit `2` (`unsupported_option`).
  - Sibling files: `sync-state.json` (per-key / per-MCP-server digests from the last sync, replacing the earlier `settings-sync.json`) and `.sync.lock` (`flock` target).
  - Existing directories lacking a valid matching `profile.json` are refused for sync and removal.

### 4.2 Conservative Tiered Sharing Matrix (allowlists only — ADR 0002)

| Tier | Entries | Strategy |
| :--- | :--- | :--- |
| **1. Shared history (symlink)** | `projects/`, `file-history/`, `paste-cache/`, `todos/`, `tasks/`, `plans/`, `transcripts/`, `history.jsonl` | Symlink into `~/.claude/<entry>` when present in Default Account; never touch `~/.claude`; preserve pre-existing user-owned symlinks/non-empty dirs (`user-owned` status). Skipped when `profile.json` `history` is `"isolated"` (reserved). |
| **2. Shared user assets (symlink / copy)** | Exactly: `skills/`, `agents/`, `commands/`, `hooks/`, `plugins/`, `output-styles/`; `CLAUDE.md`; `settings.local.json`; top-level regular non-dotfile files imported from `CLAUDE.md` via `@` (e.g. `RTK.md`, strictly contained inside `~/.claude/`) | Directories: symlink. `CLAUDE.md`: write `@~/.claude/CLAUDE.md\n`. Other listed files: atomic copy if content/mode changed (rejecting path traversal or files outside `~/.claude/`). **Every other top-level entry stays private and is listed in `SyncResult.unshared`**; extending the allowlist is a code + ADR change, not a runtime default. |
| **3. Settings merge copy** | `settings.json` | Three-way top-level key merge using digests in `sync-state.json`. Keys unchanged in Default Account preserve profile overrides (e.g. `/model`); keys updated or deleted in Default Account propagate. Both sides changed → Default Account wins, key listed in `SyncResult.overwritten`. Never symlinked. **Private routing settings** (ADR 0002) are excluded: top-level `model`, `modelPicker`, `apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport` and the routing variables inside `env` are never inherited; routing variables are stripped from the profile, and a top-level routing key is stripped only when it still holds the value an earlier sync inherited (a profile's own `/model` stays). |
| **4. State per-field merge** | `.claude.json` (Default `~/.claude.json` → `<home>/.claude.json`) | **Union** (never revoked by sync): per-project `allowedTools`, `hasTrustDialogAccepted`, `hasCompletedOnboarding`, `customApiKeyResponses.rejected`. **Three-way per server name**: user-scoped and per-project `mcpServers` (profile-added servers survive; conflicts → Default wins, listed in `overwritten`). **Three-way per key**: allowlisted scalar UI prefs. **Private**: `oauthAccount`, `userID`, feature flags, model/usage caches, everything not named. **Skipped entirely while the profile has a Live Session** (`deferred: "live_session"`). |
| **5. Strictly private runtime state** | Everything not named in tiers 1–4, including `.credentials.json`, `sessions/`, **`session-env/`**, **`shell-snapshots/`**, `backups/`, `cache/`, `ide/`, `state/`, `teams/`, `stats-cache.json`, `logs/`, `telemetry/`, `usage-data/` | Never symlinked or copied from Default Account; created organically by Claude Code inside `<home>/`. |

**Write safety for tiers 3–4**: exclusive `flock` on `<root>/<name>/.sync.lock`; read → merge → re-check target digest immediately before atomic `rename()`; retry up to 3 times on change, then fail that file with `errorCode: "concurrent_write"` without touching it.

### 4.3 Credentials & macOS Keychain Parity
- **Default Account**:
  - macOS: `security find-generic-password -s "Claude Code-credentials" -w` (5-second timeout), fallback `~/.claude/.credentials.json`.
  - Linux: `~/.claude/.credentials.json`.
- **Managed Profile**:
  - Compute `hash8 = hex(sha256(normalizedHomePath))[:8]` (lowercase hex).
  - macOS: `security find-generic-password -s "Claude Code-credentials-<hash8>" -w` (5-second timeout), fallback `<home>/.credentials.json`.
  - Linux: `<home>/.credentials.json`.
- **Encoding robustness**: parse raw UTF-8 JSON first; if macOS `security` returns hex-encoded UTF-8 bytes, hex-decode and parse JSON. Extract `claudeAiOauth.accessToken` and `claudeAiOauth.expiresAt` (only inside `quota`) and `subscriptionType` / `planTier` / `rateLimitTier`. `claudeAiOauth.refreshToken` is never read or used (ADR 0004).
- **Keychain removal (`remove`)**: on macOS, `security delete-generic-password -s "Claude Code-credentials-<hash8>"` by default (`--keep-keychain` skips it); "item not found" is success. Never touches the Default Account item.
- **Login metadata (`status --json`)**: read non-secret `oauthAccount.emailAddress` and `oauthAccount.organizationName` from `<stateFile>` (`~/.claude.json` or `<home>/.claude.json`), paired with boolean credential presence.
- **Launch auth sanitization (`run`)**: unless `--keep-auth-env` is passed, unset `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK`, `ANTHROPIC_FOUNDRY_API_KEY`, and `ANTHROPIC_CUSTOM_HEADERS` if it matches `(?i)authorization|x-api-key|api-key|bearer`. A Managed Profile launch also unsets the endpoint, cloud-provider, and model routing variables regardless of `--keep-auth-env` (ADR 0002, private routing settings). Inject `CLAUDE_CONFIG_DIR=<normalizedHome>` and `HERDR_ACCOUNTS_INJECTED_CONFIG_DIR=<normalizedHome>`.

### 4.4 Quota Probing (`quota`)
- Pre-check: if `expiresAt` is present and `<= now`, report `status: "stale"` and send no request.
- Endpoint: `GET https://api.anthropic.com/api/oauth/usage` with headers `Authorization: Bearer <token>`, `anthropic-beta: oauth-2025-04-20`, `Accept: application/json`, 6-second timeout.
- Normalize `five_hour` (`5h`), `seven_day` (`7d`), and `limits[]` fallback to integer `usedPct` (`0..100`) and millisecond `resetsAt` (filtering epoch `<= 0` sentinels), identical to Arbor ADR 0014.
- HTTP `429` parses `Retry-After` if present (clamped to `>= 600_000 ms` default 10-minute backoff) and reports `status: "rate_limited"`.
- HTTP `401` / `403` on a token that was not yet expired reports `status: "unavailable"`, `errorCode: "auth_expired"` (signaling the UI to offer `Sign in…`). A missing credential reports `status: "unavailable"`, `errorCode: "not_signed_in"`.
- Never refreshes tokens: refresh tokens rotate on use, and refreshing outside Claude Code would sign out a running session.

### 4.5 Live Session Attribution (`sessions`)
- Scan `~/.claude/sessions/*.json` (for `default`) and `<profilesRoot>/*/home/sessions/*.json` (for Managed Profiles).
- Parse `{ pid, sessionId, cwd }` and drop stale entries whose `pid` is no longer alive (`kill(pid, 0)` returns `ESRCH`).
- Returns live sessions per Account in `status --json` (displayed as `N live` badge in v1; reused directly by v2 Switch & Resume).

### 4.6 Routing & Routing Health
- **Active Pointer**: `<profilesRoot>/selected` (`0600`) holds one opaque Account id (`acc2\n`) or does not exist. Absent or empty = Default Account; `use default` deletes the file. Account `kind` is read from that Account's `profile.json`, never encoded in the pointer, so future `api-endpoint` / `external-profile` Accounts need no pointer format change. A legacy pointer containing an absolute `<home>` path (from the `claude-profile` prototype) is mapped to its Account id on first read and rewritten in canonical form; a non-empty pointer that names no launchable Account (missing, invalid, unusable, or an unmappable legacy path) is reported as `activePointer.state: "unresolved"` with `activeAccount: ""` and `warningCode: "pointer_unresolved"`, and routed launches refuse with exit `6` instead of falling back to Default (ADR 0003).
- **Shell Hook (`routing shell-init`)**:
  - Bash / Zsh function `claude()` that checks `CLAUDE_CONFIG_DIR` against `$HERDR_ACCOUNTS_INJECTED_CONFIG_DIR` (honoring manual user overrides) and checks whether `<profilesRoot>/selected` is non-empty: when empty (`default`), takes a zero-overhead fast path to `command claude "$@"`; when non-empty, delegates directly to `herdr-accounts run --harness claude --active -- "$@"`. Keeping all launch env/binary logic inside `herdr-accounts` prevents shell rc files from coupling to `CLAUDE_CONFIG_DIR` or OAuth-only assumptions.
  - Fish function `claude` using equivalent `set -q` / `command claude` / `herdr-accounts run --harness claude --active -- $argv` semantics.
- **Optional PATH Shim (`routing shim install`)**:
  - Installs an executable POSIX wrapper at `<dir>/claude` (default `<profilesRoot>/bin/claude`) that strips `<dir>` from `PATH` to prevent recursion and either bypasses straight to the real `claude` when the user explicitly overrode `CLAUDE_CONFIG_DIR`, or delegates to `herdr-accounts run --harness claude --active -- "$@"` (using the same command-agnostic `LaunchSpec` path).
- **Routing Health (`routing status --json`)**:
  - Resolves `claude` via an interactive login shell, as Herdr starts agents (`$SHELL -lic 'command -v claude'` / `type claude`), and inspects `~/.bashrc` / `~/.zshrc` / `~/.config/fish/config.fish` for `herdr-accounts routing shell-init` plus `<profilesRoot>/bin/claude` presence.
  - Classifies:
    - `mode: "shell-init"`, `healthy: true` (shell hook present)
    - `mode: "shim"`, `healthy: true` (shim installed AND `command -v claude` resolves to shim)
    - `mode: "shim"`, `healthy: false`, `warningCode: "shim_shadowed"` (shim installed, but another binary such as `mise` or Homebrew wins earlier in `PATH`; reports both paths)
    - `mode: "explicit-only"`, `healthy: true` (neither hook nor shim configured; informational, not an error)

---

## 5. Herdr Mod (`mods/account-manager/`) Specification

### 5.1 Manifest (`mod.json`)
```json
{
  "place": "right",
  "size": 320,
  "overlay": { "kind": "dialog", "width": 560, "height": 0.8 },
  "palette": [
    { "title": "Account Manager", "command": "mod.open", "args": { "name": "account-manager" }, "words": "accounts claude switch quota profile" },
    { "title": "Account Manager: Open as Tab", "command": "tab.new", "args": { "mod": "account-manager" }, "words": "accounts claude tab" },
    { "title": "Account Manager: Refresh", "command": "account-manager.refresh", "words": "accounts status quota" },
    { "title": "Account Manager: Routing & Settings", "command": "account-manager.routing", "words": "accounts routing shell shim mise" }
  ]
}
```

### 5.2 Lifecycle & Multi-Machine Runtime
- **Cold-start-safe**: implement idempotent `startLiveRuntime(cx)` bailing on `this.closed || herdr.checking?.() || !herdr.window()`, invoked from `init()` and retried at the top of `render(cx)` (enforced by `scripts/check.sh`).
- **Executable discovery**: `props().executable` (optional override), else `herdr-accounts` on `PATH`, else `~/.local/bin/herdr-accounts` (probed via `exec("sh", ["-c", ...], { on: machine })` or direct `exec("herdr-accounts", ...)` with fallback).
- **Active Machine selection**:
  - Default machine tracks `focused()?.space` → matching `spaces()` entry's `machine` (`null` = Local) until the user explicitly pins a machine in the Machine Selector.
  - Machine Selector lists `Local` plus every remote machine from `herdr.machines()`, displaying `Loading…` or `Offline` cleanly when a remote machine's layout state is `"loading"` or `"unavailable"`.
- **Quota demand gating & timers**:
  - A lightweight 5-second `cx.timer.every` tick checks whether (a) `window()?.visible === true`, (b) `autoQuota !== false`, (c) no probe is in flight for the selected machine, and (d) the selected machine's last `quota` snapshot is older than `240_000 ms` (4 min).
  - Accounts in HTTP `429` backoff (`now < backoffUntil`) retain their last good `windows` in memory with a subtle `Rate limited · retry in Xm` hint and are excluded from automatic re-probes until backoff expires; manual `Refresh` forces a fresh probe (respecting in-flight dedupe).
  - Status (`status --json`) runs on open, machine switch, manual Refresh, after any mutation (`create`, `sync`, `use`, `remove`), and every 60s while visible.
- **Built-in Sign-in Terminal flow**:
  - Clicking `Sign in…` on Account `<name>` dispatches `tab.new` in the active space on `selectedMachine` (or `space.new` with `machine: selectedMachine ?? ""` if no space exists on that machine) with:
    `argv: [resolvedBin, "run", "--harness", "claude", name, "--", "auth", "login"]`, `name: "Sign in · " + name`.
  - Sets `signingInAccount = { machine, harness: "claude", id: name, startedAt }` and polls `status --json` every 3 seconds (while window is visible, max 5 minutes). As soon as `loggedIn` flips to `true`, clears the pending state, triggers an immediate `quota` probe for that Account, and shows a brief success notice.
- **Explicit `New Tab` launch**:
  - Launches in the focused workspace folder on the selected machine (falling back to that machine's home):
    - If a matching open space exists on `selectedMachine`, calls `run("tab.new", { space, folder, argv: [resolvedBin, "run", "--harness", "claude", accountId], focus: true })` (never `cwd`).
    - Otherwise calls `run("space.new", { folder, machine: selectedMachine ?? "", argv: [resolvedBin, "run", "--harness", "claude", accountId], focus: true })`.
- **Client-local preferences**:
  - Persisted at `${herdr.appHome()}/data/herdr-works/account-manager/settings.json` via `fs.mkdir(..., { recursive: true })` + `herdr.writeTextFile(path, json, expected)` (CAS).
  - Schema: `{ "version": 1, "autoQuota": true }`. Never writes before disk hydration completes.
- **Sanitized cross-mod bridge (`shared("herdr-works.account-manager.state")`)**:
  - Written only when serialized JSON changes (loop-free).
  - Contains strictly non-secret fields per machine and harness: `activeAccount`, `routing: { mode, healthy }`, and `accounts: [{ id, kind, label, isDefault, status, loggedIn, email, org, plan, identitySubtitle, capabilities, liveSessionCount, quota }]`, and `liveSessions: [{ pid, sessionId, accountId }]` naming each Live Session's owning Account (no folders). Consumers key on `label` and `accountId`, never on kind names; Arbor reads it for its Pane Header Account badge and treats a Default Account quota `fetchedAt` within 4 minutes as fresh.

### 5.3 Clean GPUI-Free Core Modules (`mods/account-manager/core/`)
- `contract.js`: CLI argv builders, JSON parser with defensive validation, exit-code-to-error-state mapping.
- `model.js`: immutable/pure state transitions (TTL/backoff logic, least-used Account recommendation when active Account `5h >= 85%`, two-step inline `Remove?` confirm guard with 3.5s auto-disarm — disabled with a "N live sessions" hint while the Account has Live Sessions, since the mod never passes `--force` — Sign-in Terminal watcher expiry, and the `stale` quota state rendered as "Start a session to refresh" with last-known bars dimmed instead of a `Sign in…` prompt).
- `launch.js`: pure `tab.new` vs `space.new` planner (`folder` + `machine: machine ?? ""` invariants).
- `quota-format.js`: integer `usedPct` normalization, `>= 85%` critical flag, reset countdown formatter (`2h 14m`, `3d 4h`, `<1m`).
- `shared-bridge.js`: projects sanitized state and compares serialized snapshots before calling `setShared`.

---

## 6. Testing, Release & Verification Plan

### Vertical Implementation Slices
1. **Slice 1 — Go Core Engine & Tiered Sharing (`cli/internal/claude`)**: path normalization, ownership guard, allowlist Tiered Sharing with `unshared` report, `sync-state.json` + `flock` + digest re-check, 3-way `settings.json` merge with `overwritten` report, `.claude.json` per-field merge (union / per-server three-way), `status`/`create`/`sync`/`use`/`remove`/`run`, plus Go black-box E2E tests against temp `$HOME`. Required cases: a profile-side `allowedTools` approval and a profile-added MCP server survive a sync; an unknown new top-level dir in `~/.claude` is reported `unshared` and not linked; a concurrent writer to `<home>/.claude.json` during sync is never clobbered; `.claude.json` merge is deferred while a live session PID exists; `run` without `--sync` does not rewrite `.claude.json`.
2. **Slice 2 — Keychain, Quota & Live Sessions (`keychain`, `quota`, `sessions`)**: macOS `security` SHA-256 lookup + delete + Linux `.credentials.json`, mock-HTTP `quota --json` tests (200/401/429/timeout, expired `expiresAt` → `stale` with zero HTTP requests, refresh token never read, zero-token-in-stdout assertion), live PID attribution tests, `remove` refusing with `profile_in_use` and deleting the Keychain item by default.
3. **Slice 3 — Routing Engine (`routing`)**: opaque-id Active Pointer + legacy path migration, `shell-init` (bash/zsh/fish), optional PATH Shim install/uninstall + recursion prevention, Routing Health shadow detection tests.
4. **Slice 4 — Mod Core & State Machine (`mods/account-manager/core/` + `tests/`)**: GPUI-free modules tested with `node --test` against recorded JSON fixtures from the real Go binary.
5. **Slice 5 — Native GPUI Mod Views (`main.js` + `views/` + `mod.json`)**: `Accounts` & `Routing` tabs, Machine Selector, Sign-in Terminal flow, explicit `New Tab`, inline `Remove?` confirm guard, `shared()` bridge.
6. **Slice 6 — Arbor locator fallback (`arbor/`)**: every copy of `agent-transcripts.js` (`arbor-sidebar`, `arbor-status`, `arbor-toast`) falls back to `~/.claude-profiles/*/home/sessions/<pid>.json` when `~/.claude/sessions/<pid>.json` is absent, in both the shell probe and the `readTextFile` path; node tests for both paths; `./scripts/check.sh arbor` green. No dependency on Account Manager.
7. **Slice 7 — Installer, Release Workflow, Policy, `RECIPE.md` & Live Sandbox Gate**: `account-manager/install.sh`, `scripts/release.sh`, `.github/workflows/account-manager-release.yml` (`account-manager-v*`, `--latest=false`), `go test ./...` for `account-manager/cli` in `.github/workflows/check.yml`, an `account-manager/` entry in the "Auditable ES module source" exceptions of `AGENTS.md` / `CLAUDE.md` (ADR 0001), 6-section `RECIPE.md` (including the Restart-follows-current-pointer note from ADR 0003), `./scripts/check.sh account-manager`, and live macOS sandbox visual + interactive verification (`preview.png`), including that Herdr's agent status (working / blocked / done) is detected for a session launched under a Managed Profile.

### Verification Gates (Definition of Done)
- `cd account-manager/cli && go test ./...` exits `0` via black-box CLI execution compiled with `-tags herdraccounts_test` (isolating `HERDR_ACCOUNTS_TEST_USAGE_URL` and `HERDR_ACCOUNTS_TEST_PLATFORM` strictly out of production binaries; covering real symlinks, simulated `claude auth login`, stand-in `security` macOS Keychain raw/hex decoding, `httptest.Server` 200/401/429/timeout quota responses, real child PIDs, real `bash`/`zsh` shell-init execution, and zero-token-leakage assertions on stdout/stderr/files).
- `account-manager/tests/record-fixtures.sh` records real `herdr-accounts --json` fixtures and verifies zero OAuth token leakage; `./scripts/check.sh account-manager` exits `0` (6-section `RECIPE.md`, JSON syntax, GPUI JS hygiene, `core/` purity, `<= 800` lines per view file, zero-leakage scan, `herdr-app check`, `node --test`).
- Live macOS verification (docked `320px` panel + `560px` dialog overlay inspected visually in both light/dark themes, interactive click/create/switch/remove verified with real input, clean `preview.png` captured).
- **Final human acceptance checkpoint**: live interactive Claude OAuth sign-in (`auth login`), live macOS Keychain persistence across multiple real accounts, live `api.anthropic.com/api/oauth/usage` quota reads, and verifying that an Account idle past access-token expiry renders `stale` ("Start a session to refresh") rather than `Sign in…` are verified manually by the user after all automated and simulated gates pass.
