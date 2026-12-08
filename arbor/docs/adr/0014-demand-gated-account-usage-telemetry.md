# ADR 0014: Demand-Gated Read-Only Account Usage Telemetry in Canopy

Coding-agent subscriptions (Claude Code, Antigravity, Codex) enforce rolling usage windows (`5h`, `7d`, etc.) that users frequently hit mid-session, yet Arbor previously excluded vendor quota polling under a blanket zero-network posture and exposed only local token/cost estimates. Polling subscription usage unconditionally on startup would violate users' expectation of zero background credential reads or outbound network traffic when they have not asked for quota tracking, while inconsistent provider units (`remaining_fraction` vs `utilization` / `used_percent`) would make side-by-side status bar chips confusing.

Arbor therefore introduces **Account Usage** telemetry as a strictly opt-in, demand-gated subsystem integrated into the VM-scoped in-memory **Telemetry Hub** ([ADR 0004](0004-in-memory-telemetry-hub-and-static-canopy-chips.md)):

- **Opt-in schema & strict demand gating**:
  - `canopy-schema.js` registers two Telemetry Chips—`pane.quota` (`Account Usage`, eligible in `paneHeader` and `statusBar`) and `global.quota` (`Account Usage Summary`, eligible in `statusBar` only)—leaving **both OFF in `DEFAULT_CANOPY_SETTINGS`**.
  - The VM-singleton `Account Usage Collector` (`globalThis[Symbol.for("herdr-works.arbor.accountUsageCollector")]`, mirrored byte-for-byte in `arbor-pane/core/` and `arbor-status/core/`; now the Telemetry Hub's `account-usage` probe adapter, with the same cache, backoff and Refresh policy) performs **zero credential reads, zero CLI invocations, and zero network requests** whenever neither `pane.quota` nor `global.quota` is enabled in a visible Canopy bar and no explicit manual refresh is requested.
  - When enabled, polling uses a `4`-minute TTL cache (`240_000 ms`), pauses completely while `window()?.visible === false`, applies a `10`-minute backoff (`600_000 ms`) on HTTP `429` while preserving the last good snapshot, and supports an explicit `Refresh` action inside the anchored `Account Usage` popup (`arbor-status/account-usage-popup.js`) that bypasses the TTL cache.
- **Unified used-% convention**:
  - All providers normalize window metrics to integer **used % (`0..100`)** so `Context Meter`, `RAM`, and `Account Usage` escalate in the same direction (neutral `muted` at rest, escalating to `ansi3` at `>= 85%` used):
    - **Claude Code**: reads `five_hour.utilization` / `seven_day.utilization` (or `limits[]` fallback) from `GET https://api.anthropic.com/api/oauth/usage`.
    - **Antigravity (`agy`)**: runs `agy usage --json` and converts `remaining_fraction` to `round((1 - remaining_fraction) * 100)`, preserving both `Gemini` and `Claude & GPT` (`3p`) groups (`pane.quota` selects the group matching the active pane's model hint; the popup displays both).
    - **Codex**: queries `GET https://chatgpt.com/backend-api/wham/usage` when ChatGPT OAuth tokens exist (`rate_limit.primary_window` / `secondary_window` `used_percent`), falling back to tailing the newest `~/.codex/sessions/*/*/*/rollout-*.jsonl` (last `128 KiB`) `token_count` `rate_limits` record (`source: "rollout"`).
- **Placeholder vs `0px` collapse**:
  - Plain shells (`zsh`, `bash`, `pwsh`) and unsupported programs silently collapse `pane.quota` to `0px`.
  - Supported agent panes (`claude`, `antigravity`, `codex`) running on API keys or signed-out accounts render a quiet dimmed placeholder (`—`) on `pane.quota` (and `Quota —` on `global.quota` when zero providers are connected) rather than collapsing ambiguously, while the `Account Usage` popup explains `"Using API key or not signed in — no 5h / 7d quota."`.
- **Multi-machine `{ on: machine }` & zero token leakage**:
  - All probes run directly on the target local or ready remote host via `exec("sh", ["-c", ...], { on: machine, timeout: 8000 })` (checking macOS Keychain via `security find-generic-password` first on macOS, then host credential files `~/.claude/.credentials.json` and `~/.codex/auth.json`, or `agy usage --json` / Codex rollouts on that host).
  - OAuth access tokens stay confined inside the target-host shell command and are never printed to stdout, returned to the JS VM, stored in Telemetry Hub state, logged in errors, or persisted to disk.

## Consequences

- Supersedes the blanket zero-network statement for Canopy **strictly** for opt-in Account Usage probes: Arbor still makes zero `fetch()` calls anywhere, and makes zero outbound `curl` calls or credential reads by default until a user enables `pane.quota` or `global.quota` (or clicks `Refresh` in the `Account Usage` popup).
- Remote hosts running Claude Code, Antigravity, or Codex under distinct accounts report their own host's subscription usage rather than falsely displaying the local laptop's quota.
- Both `arbor-pane` (static, pointer-transparent `pane.quota`) and `arbor-status` (`pane.quota`, clickable `global.quota`, and the `Account Usage` popup) share one in-memory collector without duplicate polls or `setShared()` churn.
