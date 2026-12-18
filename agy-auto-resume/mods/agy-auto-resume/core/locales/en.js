// Canonical English (`en`) built-in locale catalog for Agy Auto Resume
// (docs/adr/0003). GPUI-free plain ES module; every other catalog mirrors these keys.

export const EN_LOCALE = Object.freeze({
  // Panel chrome
  "panel.machines": "Machines",
  "panel.refresh": "Refresh",
  "panel.checking": "Checking…",
  "panel.connecting": "Connecting…",
  "panel.working": "Working…",
  "panel.copy": "Copy",
  "panel.copied": "Copied",
  "panel.manualCommand": "Manual command",
  "panel.hideManualCommand": "Hide manual command",
  "host.local": "Local",

  // Host status badges
  "badge.ready": "Ready",
  "badge.paused": "Paused",
  "badge.setupNeeded": "Setup needed",
  "badge.updateNeeded": "Update needed",
  "badge.notInstalled": "Not installed",
  "badge.offline": "Offline",
  "badge.timedOut": "Timed out",
  "badge.error": "Error",

  // Host actions (idle label / busy label)
  "action.retry": "Retry",
  "action.install": "Install",
  "action.installing": "Installing…",
  "action.update": "Update",
  "action.updating": "Updating…",
  "action.completeSetup": "Complete setup",
  "action.settingUp": "Setting up…",
  "action.restart": "Restart",
  "action.restarting": "Restarting…",

  // Card body and guidance
  "card.paused": "Paused on this machine. Turn on to watch Antigravity sessions.",
  "card.watching": "Watching Antigravity sessions — nothing rate-limited right now.",
  "card.installHint": "Installs the background service and Antigravity hook on this machine.",
  "card.setup.both": "Registers the Antigravity hook and starts the background service.",
  "card.setup.hookMissing":
    "Antigravity hook isn't registered yet. Complete setup to start watching sessions.",
  "card.setup.serviceStopped":
    "Background service is stopped. Complete setup to start watching sessions.",
  "card.restart.withVersion": "Updated to {version} — restart service to apply.",
  "card.restart.generic": "Service restart needed to apply update.",
  "card.waiting.one": "{count} waiting",
  "card.waiting.other": "{count} waiting",

  // Offline reasons
  "offline.timeout": "Status check timed out. The machine may be slow or busy.",
  "offline.unreachable": "Could not reach this machine over herdr-core.",
  "offline.queryFailed": "Failed to query herdr-agy-resume on this machine.",
  "offline.generic": "Machine is currently offline. Reconnect in Herdr, then refresh.",

  // Embedded toolbar summary
  "summary.ready.one": "{count} ready",
  "summary.ready.other": "{count} ready",
  "summary.paused.one": "{count} paused",
  "summary.paused.other": "{count} paused",
  "summary.setupNeeded.one": "{count} setup needed",
  "summary.setupNeeded.other": "{count} setup needed",
  "summary.updateNeeded.one": "{count} update needed",
  "summary.updateNeeded.other": "{count} update needed",
  "summary.notInstalled.one": "{count} not installed",
  "summary.notInstalled.other": "{count} not installed",
  "summary.offline.one": "{count} offline",
  "summary.offline.other": "{count} offline",

  // Resume Entry rows
  "entry.untitled": "Session",
  "entry.retry": "Retry {attempt}",
  "entry.retryOfCap": "Retry {attempt}/{cap}",
  "countdown.dueNow": "Due now",
  "countdown.days": "{days}d",
  "countdown.daysHours": "{days}d {hours}h",
  "countdown.daysMinutes": "{days}d {minutes}m",
  "countdown.hoursMinutes": "{hours}h {minutes}m",
  "countdown.minutesSeconds": "{minutes}m {seconds}s",
  "countdown.seconds": "{seconds}s",
  "date.monthDayTime": "{month} {day}, {time}",
  "date.month.1": "Jan",
  "date.month.2": "Feb",
  "date.month.3": "Mar",
  "date.month.4": "Apr",
  "date.month.5": "May",
  "date.month.6": "Jun",
  "date.month.7": "Jul",
  "date.month.8": "Aug",
  "date.month.9": "Sep",
  "date.month.10": "Oct",
  "date.month.11": "Nov",
  "date.month.12": "Dec",

  // Version compatibility
  "compat.updateAvailable": "Update available",
  "compat.modUpdateAvailable": "Mod update available",
  "compat.protocolUnknown": "unknown",
  "compat.hostProtocolUnsupported":
    "Host binary uses unsupported protocol {reported} (mod requires v{required}). Update herdr-agy-resume on this machine.",
  "compat.hostProtocolNewer":
    "Host binary uses newer protocol v{reported} (mod supports v{required}). Update the Agy Auto Resume mod in Herdr.",

  // Host Daemon command outcomes
  "error.commandTimedOut": "Command timed out.",
  "error.commandFailed": "Command failed.",
  "error.commandExit": "Command returned an error (exit {code}).",
  "error.cliExit": "herdr-agy-resume exited with code {code}.",
  "error.cliUnexpectedOutput": "herdr-agy-resume returned unexpected output.",
  "error.installFailed": "Installation failed. Use the manual command below.",
  "error.installFailedShort": "Installation failed.",

  // Installer progress
  "step.checkingPlatform": "Checking platform…",
  "step.buildingFor": "Building for {platform}…",
  "step.buildingOn": "Building on {host} ({platform})…",
  "step.preparingBinary": "Preparing binary…",
  "step.downloading": "Downloading v{version}…",
  "step.downloadingOn": "Downloading v{version} on {host}…",
  "step.buildingFromRepo": "Building from repository…",
  "step.buildingFromRepoOn": "Building from repository on {host}…",
  "step.installingBinary": "Installing binary…",
  "step.installingBinaryOn": "Installing binary on {host}…",
  "step.uploadingTo": "Uploading to {host}…",
  "step.configuring": "Configuring hook & service…",
  "step.restartingService": "Restarting service…",

  // Installer failures
  "install.acquireFailed":
    "Could not acquire herdr-agy-resume for {platform}. Install Go or authenticate gh for private releases.",
  "install.acquireFailedWithNotes":
    "Could not acquire herdr-agy-resume for {platform}: {notes}. Install Go or authenticate gh for private releases.",
  "install.acquireFailedLocal":
    "Could not acquire herdr-agy-resume for {platform}. Install Go locally or authenticate gh for private releases.",
  "install.acquireFailedLocalWithNotes":
    "Could not acquire herdr-agy-resume for {platform}: {notes}. Install Go locally or authenticate gh for private releases.",
  "install.binaryFailedLocal": "Failed to install binary locally: {detail}",
  "install.binaryFailedOn": "Failed to install binary on {host}: {detail}",
  "install.uploadFailed": "Failed to upload binary to {host}: {detail}",
  "install.verifyFailed": "Uploaded binary failed verification on {host}: {detail}",
  "install.setupFailed": "Binary installed, but setup failed: {detail}",
  "install.setupDidNotSucceed": "herdr-agy-resume install did not succeed.",
  "install.sumsMissing": "Downloaded release is missing SHA256SUMS.",
  "install.checksumMissing": "Checksum for {asset} is missing from SHA256SUMS; refusing to install.",
  "install.checksumMismatch":
    "Checksum mismatch for {asset} (expected {expected}…, got {actual}…); refusing to install.",
  "install.extractFailed": "Failed to extract {asset}: {detail}",
  "install.noReleaseArchive": "no release archive found for {asset}",
  "install.genericInstallError": "install error",
  "install.genericUploadError": "upload error",
  "install.genericVerifyError": "verify error",
  "install.detectPlatformFailed": "Could not detect target machine platform.",
  "install.unsupportedPlatform": "Unsupported target platform ({platform}).",
  "install.tempDirFailed": "Could not create temporary staging directory.",
  "install.sha256Missing": "Could not compute SHA-256 checksum (sha256sum or shasum is required).",
  "install.detectWindowsArchFailed": "Could not detect local Windows architecture.",
  "install.unsupportedWindowsArch": "Unsupported Windows architecture ({arch}).",
  "install.sha256WindowsFailed": "Could not compute SHA-256 checksum via PowerShell Get-FileHash.",
  "install.binaryReusePosixOnly": "Same-platform binary reuse is only supported for POSIX targets.",
  "install.unsafeUploadArgs": "Unsafe whitespace or control characters in Windows hc upload arguments.",
  "install.remoteWindowsUnsupported": "Remote Windows finalization is not supported.",

  // Installer diagnostic notes (joined into install.acquireFailedWithNotes)
  "note.goMissingLocal": "Go toolchain not found locally",
  "note.goMissingOn": "Go toolchain not found on {host}",
  "note.localBuildFailed": "local build failed ({detail})",
  "note.remoteBuildFailed": "remote build failed ({detail})",
  "note.reuseLocalBinaryFailed": "could not reuse local binary",
  "note.localReleaseUnavailable": "local release unavailable ({detail})",
  "note.remoteReleaseUnavailable": "remote release unavailable ({detail})",
  "note.localRepoBuildFailed": "local repository build failed ({detail})",
  "note.remoteRepoBuildFailed": "remote repository build failed ({detail})",
  "note.ghFetchFailed": "could not fetch repository source via gh",
  "note.ghFetchFailedOn": "could not fetch repository source via gh on {host}",
  "note.ghNotAuthenticated": "gh CLI is not authenticated for private repository access",
  "note.ghNotAuthenticatedOn": "gh CLI is not authenticated on {host}",
  "note.stagingFailedOn": "could not create staging directory on {host}",
  "note.localStagingFailed": "could not create local staging directory",
  "note.hcMissing": "local hc CLI not found",
  "note.hcMissingAirGapped": "local hc CLI not found for air-gapped upload",
  "note.hcUploadFailed": "local hc upload failed ({detail})",
});
