# Agy Auto Resume

The piece that monitors running Antigravity (`agy`) sessions on local and remote hosts and automatically sends `continue` once a session's rate limit or quota window resets. Kit-wide terms such as Piece are defined in the root `GLOSSARY.md`.

## Language

**Agy Auto Resume**:
The piece in this kit that pairs per-host background daemons with a compact Herdr settings panel (also embeddable as an Arbor Settings tab) to recover rate-limited Antigravity sessions automatically.
_Owner_: `mods/agy-auto-resume/core/controller.js` (`createAutoResumeController`, `discoverMachines`), `mods/agy-auto-resume/core/host-projection.js` (`projectPanelShell`)
_Avoid_: Auto-typer, quota poller, TUI watcher

**Host Daemon**:
The persistent `herdr-agy-resume` background process running on one target machine (local or remote) that receives stop events, maintains that machine's Resume Queue on disk, and dispatches resumes even while Herdr is closed or another client machine sleeps.
_Owner_: `mods/agy-auto-resume/core/protocol.js` (`createHostTarget`, `createHostCliGateway`, `evaluateCompatibility`), `mods/agy-auto-resume/core/installer.js` (`installOrUpgradeHost`)
_Avoid_: Local worker, GUI timer, remote agent

**Host Toggle**:
A Host Daemon's per-machine enable switch (enabled by default). Turning a Host Toggle off immediately cancels all pending Resume Entries on that machine and stops queueing new ones until turned back on.
_Owner_: `mods/agy-auto-resume/core/protocol.js` (`createHostCliGateway`), `mods/agy-auto-resume/core/host-projection.js` (`projectHostCard`)
_Avoid_: Pause switch, global mute

**Resume Queue**:
A Host Daemon's persisted collection of pending Resume Entries for halted Antigravity terminals on that machine, holding at most one entry per Herdr terminal.
_Avoid_: Retry list, job cache

**Resume Entry**:
One scheduled auto-resume for a halted Antigravity terminal, capturing the target wall-clock time (`resumeAt`), the terminal's turn snapshot, whether timing came from an explicit reset duration or transient backoff, and the consecutive no-progress failure count.
_Owner_: `mods/agy-auto-resume/core/host-projection.js` (`projectResumeEntry`), `mods/agy-auto-resume/core/countdown.js` (`formatCountdown`, `formatTargetTime`)
_Avoid_: Task, timer job, ticket

**Incident**:
A single rate-limit stop occurrence on an Antigravity terminal. Manually cancelling a Resume Entry (`×`) dismisses only that Incident; a fresh rate limit after the user resumes the session creates a new Incident.
_Owner_: `mods/agy-auto-resume/core/protocol.js` (`createHostCliGateway`), `mods/agy-auto-resume/core/controller.js` (`cancelIncident`)
_Avoid_: Session mute, terminal blocklist

**Stop Hook**:
Antigravity's native lifecycle `Stop` hook registered in `~/.gemini/config/hooks.json` that pushes structured error stop payloads directly to `herdr-agy-resume` without TUI screen scraping.
_Owner_: `mods/agy-auto-resume/core/protocol.js` (`createHostTarget`, `createHostCliGateway`, `buildManualHookCommand`), `mods/agy-auto-resume/core/host-projection.js` (`projectHostCard`)
_Avoid_: Screen scraper, transcript watcher

**Pre-Send Gate**:
The verification step run immediately before sending `continue`, requiring the Host Toggle to be on, the terminal to be live with `agy` in the foreground, status neither `working` nor `blocked`, and the terminal's turn unchanged since queueing.
_Avoid_: Blind send, forced send

**Progress Reset**:
Clearing a terminal's consecutive no-progress retry counter once a resumed session runs normally past the immediate-failure window, allowing overnight tasks to cross multiple quota windows while still halting back-to-back immediate failures at the retry cap.
_Avoid_: Infinite retry, cooldown bypass
