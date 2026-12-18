# Session event detection over TUI scraping and global usage probes

Status: accepted

Antigravity holds OAuth credentials per running session rather than solely in a single shared global account, so different terminals on one host may be logged into different accounts; meanwhile, empirical inspection of Antigravity's `transcript.jsonl` and `transcript_full.jsonl` shows that `ERROR_MESSAGE` steps (such as HTTP 429 quota exhaustion) are omitted from transcripts. We therefore detect rate-limit stops through Antigravity's native `Stop` hook (carrying `terminationReason: "ERROR"`, verbatim error text with per-session reset duration, `conversationId`, `modelName`, and inherited `HC_TERMINAL_ID`) backed by `hc events` and per-PID `cli-*.log` inspection for live verification, pre-existing sessions, and auto-cancellation—never calling global `agy usage --json` and never scraping TUI screen text.

## Considered Options

- **Global `agy usage --json` polling**: Queries only whichever account currently occupies the host's default token store, giving wrong quota state for sessions signed into other accounts.
- **`transcript.jsonl` parsing**: Skips `ERROR_MESSAGE` steps entirely, missing planner HTTP 429 stops.
- **TUI screen scraping (`hc read` / `terminalRows`)**: Fragile against formatting changes, wrapped lines, and stale scrollback errors left above later successful turns.
- **`Stop` hook + `hc events` / per-PID `cli-*.log`**: Structured, per-session, account-accurate (reset durations come directly from that session's own API error), and resilient across both Linux and macOS.

## Consequences

- `herdr-agy-resume install` safely merges a guarded `"herdr-agy-resume"` entry into `~/.gemini/config/hooks.json` without touching existing user hooks, and `uninstall` removes only that key.
- Subagent/swarm worker stops sharing a parent `HC_TERMINAL_ID` are deduplicated per terminal so only the terminal's root session is queued.
- Transient 429/503 errors without an explicit reset duration fall back to capped exponential backoff with Progress Reset rather than probing external usage endpoints.
