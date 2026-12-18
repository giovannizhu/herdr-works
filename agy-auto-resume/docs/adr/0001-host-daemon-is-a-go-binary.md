# Host Daemon is a Go binary (`herdr-agy-resume`)

Status: accepted

A Herdr mod runs only inside the client GUI process and stops whenever Herdr quits or a laptop sleeps, whereas users need remote VPS and overnight Antigravity sessions to resume automatically when their quota resets hours later. We therefore run the scheduling, event watching, and `hc send` dispatch inside a single static, cgo-free Go binary (`herdr-agy-resume`) installed as a background user service on each target machine, while the Herdr mod acts strictly as a thin multi-machine control panel communicating over `herdr.exec(..., { on: machine })`.

## Considered Options

- **Pure Herdr JS mod with `cx.timer`**: Zero install on target hosts, but fails completely whenever the Mac sleeps or Herdr closes, violating the remote overnight resume requirement.
- **Node or Python host daemon**: Requires a managed runtime version on every Linux VPS and macOS host.
- **Static Go binary (`herdr-agy-resume`)**: Single dependency-free executable across macOS (arm64/amd64) and Linux (amd64/arm64), with native OS user-service installation (`systemd --user`, `launchd`, and detached-process fallback).

## Consequences

- `agy-auto-resume/cli/` contains auditable Go source alongside a dedicated release workflow (`.github/workflows/herdr-agy-resume-release.yml` with `--latest=false`) and checksum-verified `agy-auto-resume/install.sh`.
- The Herdr mod runs zero background timers when closed, opens no custom network ports, and reuses Herdr's authenticated `herdr-core` transport (`herdr.exec`) for every local and remote machine.
