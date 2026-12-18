package cli

func skillManual() string {
	return `# herdr-accounts — Agent Usage Manual

herdr-accounts manages isolated coding-agent Accounts (the Default Account, Managed Profiles,
Magpie Links, and API Endpoint Accounts) with conservative allowlist Tiered Sharing, safe
concurrent sync, Live Session attribution, opaque-id Active Pointers, and command-agnostic
LaunchSpec execution.

## Commands

- herdr-accounts status [--harness claude|antigravity|agy] [--refresh-identity] [--json]
  Zero-network snapshot (schemaVersion: 1) of platform, headless display status, Active Pointer,
  Routing Health, Accounts, login metadata, sync state, Live Sessions, compatibility, and each
  Account's lastLaunchedAt (RFC 3339 UTC time of its last run launch on this Machine, "" when never).
  Omitting --harness aggregates all detected Harnesses (claude, antigravity). Pass --refresh-identity
  when polling a signing-in Account to bypass cached Antigravity identity TTLs.

- herdr-accounts create [--harness claude|antigravity|agy] <name> [--json]
  Validates <name> (^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$, rejecting default/selected/bin),
  provisions a 0700 Managed Profile via allowlist Tiered Sharing, and writes 0600 profile.json last.

- herdr-accounts sync [--harness claude|antigravity|agy] [<name> | --all] [--json]
  Re-applies idempotent allowlist Tiered Sharing under exclusive flock (.sync.lock) with
  pre-rename digest re-checks. Skips .claude.json (Claude) or settings.json (Antigravity) merge
  while Live Sessions exist (deferred: "live_session"). Reports unshared top-level entries and
  overwritten conflict keys.

- herdr-accounts use [--harness claude|antigravity|agy] <name | default> [--json]
  Atomically writes the opaque Account id to <profilesRoot>/selected (0600), or deletes the
  pointer file for default. Never provisions: an id that names no Account exits 2
  (account_not_found); create it first with create or endpoint create.

- herdr-accounts run [--harness claude|antigravity|agy] (--active | <name | default>) [--sync | --no-sync] [--keep-auth-env] -- [args...]
  Resolves target Account, builds LaunchSpec (for Claude: stripping conflicting auth env vars unless
  --keep-auth-env and injecting normalized CLAUDE_CONFIG_DIR + HERDR_ACCOUNTS_INJECTED_CONFIG_DIR;
  for Antigravity: verifying Fail-Closed binary/log compatibility and passing --app_data_dir=<rel>
  + AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 for Managed Profiles while keeping real HOME untouched;
  always setting HERDR_ACCOUNTS_ACCOUNT=<id>, "default" included, for status lines and prompts),
  records the launch time, and execs the real binary (claude or agy). Only recreates missing allowlisted symlinks by default; full-syncs
  only when Default Account digests changed and no Live Session exists. With --active, a
  non-empty Active Pointer that names no launchable Account refuses with exit 6
  (pointer_unresolved) and never falls back to the Default Account; status reports it as
  activePointer.state "unresolved". The Shell Hook and PATH Shim never run plain claude or agy for a
  non-empty pointer either: with herdr-accounts missing they refuse (status 1) and print how to
  fix it; a pointer file they cannot read is passed to run --active, which refuses with exit 6.

- herdr-accounts run [--harness claude|antigravity|agy] (--active | <name | default>) --check [--json]
  Runs every refusal check of that launch without provisioning, syncing, or exec'ing claude/agy;
  exit 0 with {schemaVersion, account, launchable: true}, else the launch's own exit code and error.

- herdr-accounts remove [--harness claude|antigravity|agy] <name> --yes [--force] [--keep-keychain] [--json]
  Verifies ownership marker and path containment, refuses without --yes, refuses with
  profile_in_use (exit 2) while Live Sessions exist unless --force, clears a matching Active
  Pointer, deletes the Account's secrets (Claude Keychain item, Antigravity isolated token file,
  API Endpoint key) by default (--keep-keychain opts out, missing item succeeds, Default Account
  credentials are never touched), unlinks symlinks without traversing the Default Account home,
  and deletes the profile directory. The result's secretDeleted says whether a secret was deleted
  (keychainDeleted is kept for older callers and means the same).

- herdr-accounts endpoint create [--harness claude] <id> --base-url <url> [--name <display>]
      [--model|--opus|--sonnet|--haiku|--fable|--subagent <model>] [--effort low|medium|high|xhigh|max|auto]
      [--auth bearer|x-api-key] [--key-env <VAR> | --key-stdin] [--allow-insecure-http] [--json]
- herdr-accounts endpoint edit [--harness claude] <id> [same flags; an empty value clears a model or effort] [--json]
- herdr-accounts endpoint set-key [--harness claude] <id> [--key-env <VAR>] [--json]
  API Endpoint Accounts launch the Harness against a third-party endpoint: run sets
  ANTHROPIC_BASE_URL, the key (ANTHROPIC_AUTH_TOKEN for bearer, ANTHROPIC_API_KEY for x-api-key),
  the per-tier model variables, and CLAUDE_CODE_EFFORT_LEVEL, after unsetting every caller routing
  and credential variable (even with --keep-auth-env). The key is either an environment variable
  read at launch (--key-env) or a stored secret (macOS login Keychain, elsewhere an owner-only
  endpoint.key next to the isolated home). A key is only ever read from stdin (--key-stdin, or
  set-key; both prompt with echo off on a terminal; ASCII letters, digits, and . _ ~ + / = : - only,
  else invalid_key, exit 2, leaving any stored key unchanged), never from an argument, and never appears
  in status, errors, or endpoint.json. remove deletes the stored secret. A missing or unreadable
  key refuses the launch with exit 10 (endpoint_key_env_missing, endpoint_secret_missing,
  endpoint_secret_unreadable). A plain http base URL is accepted only for a loopback host
  (localhost, 127.0.0.0/8, ::1); any other host needs --allow-insecure-http (else
  insecure_base_url, exit 2), since the key would travel unencrypted.

- herdr-accounts quota [--harness claude|antigravity|agy] [<name> | --all] [--source <source>[,<source>]] [--json]
  Read-only Quota Snapshot probe. For Claude: pre-checks claudeAiOauth.expiresAt (returning status
  "stale" with zero HTTP requests when expired; refresh tokens are never read or used) and queries
  GET https://api.anthropic.com/api/oauth/usage strictly inside Go memory, returning normalized 5h/7d
  integer percentages, reset timestamps, plan metadata, and error/backoff codes. For Antigravity:
  runs official "agy usage --json" (bounded-parallel up to 4 concurrent, 15s timeout) and returns
  grouped dual-pool QuotaWindow entries ("Gemini Models", "Claude and GPT models"). Single-account
  HTTP 429 exits 4; --all exits 0 so healthy Accounts still render. Each reading carries a source
  ("anthropic-oauth", "antigravity-cli", "magpie", "none"); --source (comma-separated) keeps only
  Accounts read from those sources, so fast readings need not wait for Magpie.
  Switch suggestion: quota and status both carry harnesses.<id>.suggestion, null or
  {fromAccount, toAccount, toUsedPct, window{id, label, usedPct, resetsAt, group?}}. It appears when a
  window of the Account the Active Pointer names is at or above 90% used, and names the launchable
  Account whose most-used window is lowest (comparing within the saturated pool when group is set;
  never a hidden Link, nor a Link while the gateway is down). Only readings with used-percentage
  windows compare; balances never do. It weighs the latest reading per Account from quota calls of
  the last 10 minutes (any source; kept credential-free in <profilesRoot>/.quota-readings.json), so
  status stays offline. Nothing switches automatically: only "use" changes the Active Pointer.

- herdr-accounts routing status [--harness claude|antigravity|agy] [--dir <path>] [--json]
  Inspects shell rc hooks (~/.bashrc, ~/.zshrc, fish config.fish and conf.d/herdr-accounts.fish),
  the installed PATH Shim,
  and effective PATH precedence. Classifies mode as "shell-init", "shim", or "explicit-only".
  Exits 5 with warningCode "shim_shadowed" when an earlier PATH entry shadows an installed shim.

- herdr-accounts routing shell-init [--harness claude|antigravity|agy] [--shell bash|zsh|fish]
  Prints thin-delegator shell functions for bash, zsh, or fish (auto-detecting $SHELL when omitted;
  emitting all detected Harnesses when --harness is omitted) with a zero-overhead default fast path,
  manual override bypass, and delegation to "herdr-accounts run --harness <id> --active --".

- herdr-accounts routing hook install|uninstall|status [--harness claude|antigravity|agy] [--shell bash|zsh|fish] [--json]
  Opt-in: manages one marked block ("# >>> herdr-accounts shell hook >>>" ... "<<<") that evals
  unified routing shell-init, in ${ZDOTDIR:-$HOME}/.zshrc, ~/.bashrc (never ~/.bash_profile), or
  ~/.config/fish/conf.d/herdr-accounts.fish (deleted on uninstall). Idempotent; install upgrades
  legacy single-harness blocks in place; uninstall removes only the block, restoring the file byte
  for byte. Backs the file up once to <file>.herdr-accounts.bak. A hand-added shell-init line
  elsewhere means state "manual" and no write. "status" prints state (absent|installed|manual),
  needsUpgrade, the file, and the exact block.

- herdr-accounts native restore [--harness claude] [--json]
  Native Settings Override: while ~/.claude/settings.json carries a credential, endpoint, or
  cloud-provider routing key, the Default Account runs on those settings instead of its
  subscription. status then sets nativeOverride on the default row: {settingsFile, keys (names
  only, e.g. "env.ANTHROPIC_BASE_URL", "model"; never values), restore ("magpie" when Magpie's
  command is on PATH, else "")}. A model pick or effort alone is not reported. "native restore"
  runs "magpie claude default" (Magpie's own restore) and returns {restoredBy, nativeOverride};
  it refuses with exit 2 native_restore_unavailable without Magpie, exit 1 native_restore_failed
  when the command fails, and never prints Magpie's output.

- herdr-accounts routing shim install|uninstall|status [--harness claude|antigravity|agy] [--dir <path>] [--json]
  Atomically manages an opt-in recursion-safe POSIX PATH Shim (default <profilesRoot>/bin/claude
  or <profilesRoot>/bin/agy), refuses to overwrite or remove foreign binaries (exit 2,
  foreign_binary), and reports PATH order.

## Magpie Links

  Every Magpie Preset whose Claude Code main model is a gateway model ("provider/model") is listed
  by status as an Account of kind "magpie-link" with id "magpie-<preset>" (names that are not valid
  ids are slugged and suffixed with a short digest) and a "magpie" object: {preset, mapping{main,
  opus, sonnet, haiku, fable, subagent}, effort}. There is no import step: use, run, and sync accept
  the id directly. Each launch re-reads the Preset (model mapping, effort) and Magpie's Claude
  launch settings (gateway address, token, capability table) and passes them to the Harness in the
  process environment only. Magpie's files are never written. The isolated directory is provisioned
  on first run or sync; ids starting with "magpie-" are reserved and cannot be created.
  The "magpie" object also carries hidden, overrides{tier: model}, and tierEfforts{tier: effort};
  mapping and effort are what a launch uses (Preset values with overrides on top).
  Before launch a Link probes the gateway with one bounded loopback TCP connect and refuses
  (never launching the Default Account, never starting Magpie) with exit 7
  magpie_gateway_unreachable, exit 8 magpie_preset_missing (Preset gone or Preset store
  unreadable), or exit 9 magpie_launch_settings_missing. status adds harnesses.claude.magpie:
  {state: "absent"|"available"|"unavailable", detail, launchSettings: "ok"|"missing",
  gateway: "reachable"|"unreachable"|"unknown", orphans: [{id, preset, configDir, liveSessions}]}
  and capabilities.magpieLinks (false on a Machine without Magpie). Unreadable or unrecognised
  Magpie files report "unavailable" and list no Links; other kinds keep working. An orphaned
  Link directory (its Preset vanished) is kept until "remove <id> --yes".
  Magpie's config directory: $XDG_CONFIG_HOME/magpie when set, else ~/.config/magpie on Linux
  and ~/Library/Application Support/magpie on macOS (where the first existing candidate wins).

- herdr-accounts link hide|unhide [--harness claude] <link> [--json]
  Hides or unhides a Link. Hidden Links stay listed (magpie.hidden true) and launchable.
- herdr-accounts link override [--harness claude] <link> --tier <tier> --model <provider/model> [--json]
  Makes one tier (main, opus, sonnet, haiku, fable, subagent) use a gateway model on this Link
  only; the other tiers keep following the Preset live. Magpie's files are never written.
- herdr-accounts link clear [--harness claude] <link> (--tier <tier> | --all) [--json]
  Drops overrides so the tier follows the Preset again.
- herdr-accounts link models [--harness claude] [--json]
  Gateway models offered to Claude Code: {models:[{model, name, group, efforts}], source}. Source
  "listing" parses "magpie models claude"; "capabilities" falls back to the capability table in
  Magpie's Claude launch settings; "none" when neither is readable.
  Link verbs on an id that is not a Magpie Link exit 2 with error code "link_not_found".
  When magpie-links.json cannot be parsed, hide, unhide, override, and clear refuse with exit 1
  "link_prefs_unreadable" and never overwrite it (Links meanwhile follow their Presets); fix or
  delete the file.

## Fixed Exit Codes

  0  Success
  1  Unexpected runtime / I/O / exec error
  2  Invalid argument, invalid name, ownership mismatch, profile in use, unsupported option, or corrupt JSON
  3  Account not signed in
  4  Upstream rate-limited (HTTP 429) on single-Account probe
  5  Routing Health check failed (shim or hook shadowed)
  6  Routed launch refused: the non-empty Active Pointer names no launchable Account
     (error code "pointer_unresolved"; recover with "use <account>" or "use default")
  7  Magpie Link launch refused: Magpie's gateway is not running ("magpie_gateway_unreachable")
  8  Magpie Link launch refused: its Preset is gone or unreadable ("magpie_preset_missing")
  9  Magpie Link launch refused: Magpie's Claude launch settings are missing ("magpie_launch_settings_missing")
  10 API Endpoint key unavailable (environment variable unset, or stored key missing or unreadable)
`
}
