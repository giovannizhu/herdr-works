// German (`de`) built-in locale catalog for Agy Auto Resume
// (docs/adr/0003). GPUI-free plain ES module; keys mirror `en.js`.

export const DE_LOCALE = Object.freeze({
  // Panel chrome
  "panel.machines": "Maschinen",
  "panel.refresh": "Aktualisieren",
  "panel.checking": "Wird geprüft…",
  "panel.connecting": "Verbinde…",
  "panel.working": "Wird ausgeführt…",
  "panel.copy": "Kopieren",
  "panel.copied": "Kopiert",
  "panel.manualCommand": "Manueller Befehl",
  "panel.hideManualCommand": "Manuellen Befehl ausblenden",
  "host.local": "Lokal",

  "badge.ready": "Bereit",
  "badge.paused": "Pausiert",
  "badge.setupNeeded": "Einrichtung nötig",
  "badge.updateNeeded": "Update nötig",
  "badge.notInstalled": "Nicht installiert",
  "badge.offline": "Offline",
  "badge.timedOut": "Zeitüberschreitung",
  "badge.error": "Fehler",

  "action.retry": "Erneut versuchen",
  "action.install": "Installieren",
  "action.installing": "Wird installiert…",
  "action.update": "Aktualisieren",
  "action.updating": "Wird aktualisiert…",
  "action.completeSetup": "Einrichtung abschließen",
  "action.settingUp": "Wird eingerichtet…",
  "action.restart": "Neu starten",
  "action.restarting": "Wird neu gestartet…",

  "card.paused":
    "Auf dieser Maschine pausiert. Einschalten, um Antigravity-Sitzungen zu überwachen.",
  "card.watching": "Überwacht Antigravity-Sitzungen – derzeit ist keine ratenbegrenzt.",
  "card.installHint":
    "Installiert den Hintergrunddienst und den Antigravity-Hook auf dieser Maschine.",
  "card.setup.both": "Registriert den Antigravity-Hook und startet den Hintergrunddienst.",
  "card.setup.hookMissing":
    "Der Antigravity-Hook ist noch nicht registriert. Schließen Sie die Einrichtung ab, um Sitzungen zu überwachen.",
  "card.setup.serviceStopped":
    "Der Hintergrunddienst ist gestoppt. Schließen Sie die Einrichtung ab, um Sitzungen zu überwachen.",
  "card.restart.withVersion": "Auf {version} aktualisiert – Dienst neu starten, um es anzuwenden.",
  "card.restart.generic": "Dienst-Neustart nötig, um das Update anzuwenden.",
  "card.waiting.one": "{count} wartet",
  "card.waiting.other": "{count} warten",

  "offline.timeout":
    "Die Statusprüfung hat das Zeitlimit überschritten. Die Maschine ist eventuell langsam oder ausgelastet.",
  "offline.unreachable": "Diese Maschine ist über herdr-core nicht erreichbar.",
  "offline.queryFailed": "herdr-agy-resume konnte auf dieser Maschine nicht abgefragt werden.",
  "offline.generic":
    "Die Maschine ist offline. Verbinden Sie sie in Herdr neu und aktualisieren Sie dann.",

  "summary.ready.one": "{count} bereit",
  "summary.ready.other": "{count} bereit",
  "summary.paused.one": "{count} pausiert",
  "summary.paused.other": "{count} pausiert",
  "summary.setupNeeded.one": "{count} braucht Einrichtung",
  "summary.setupNeeded.other": "{count} brauchen Einrichtung",
  "summary.updateNeeded.one": "{count} braucht Update",
  "summary.updateNeeded.other": "{count} brauchen Update",
  "summary.notInstalled.one": "{count} nicht installiert",
  "summary.notInstalled.other": "{count} nicht installiert",
  "summary.offline.one": "{count} offline",
  "summary.offline.other": "{count} offline",

  "entry.untitled": "Sitzung",
  "entry.retry": "Versuch {attempt}",
  "entry.retryOfCap": "Versuch {attempt}/{cap}",
  "countdown.dueNow": "Jetzt fällig",
  "countdown.days": "{days} T",
  "countdown.daysHours": "{days} T {hours} Std",
  "countdown.daysMinutes": "{days} T {minutes} Min",
  "countdown.hoursMinutes": "{hours} Std {minutes} Min",
  "countdown.minutesSeconds": "{minutes} Min {seconds} s",
  "countdown.seconds": "{seconds} s",
  "date.monthDayTime": "{day}. {month}, {time}",
  "date.month.1": "Jan.",
  "date.month.2": "Feb.",
  "date.month.3": "März",
  "date.month.4": "Apr.",
  "date.month.5": "Mai",
  "date.month.6": "Juni",
  "date.month.7": "Juli",
  "date.month.8": "Aug.",
  "date.month.9": "Sept.",
  "date.month.10": "Okt.",
  "date.month.11": "Nov.",
  "date.month.12": "Dez.",

  "compat.updateAvailable": "Update verfügbar",
  "compat.modUpdateAvailable": "Mod-Update verfügbar",
  "compat.protocolUnknown": "unbekannt",
  "compat.hostProtocolUnsupported":
    "Das Host-Binary nutzt das nicht unterstützte Protokoll {reported} (Mod erfordert v{required}). Aktualisieren Sie herdr-agy-resume auf dieser Maschine.",
  "compat.hostProtocolNewer":
    "Das Host-Binary nutzt das neuere Protokoll v{reported} (Mod unterstützt v{required}). Aktualisieren Sie den Agy-Auto-Resume-Mod in Herdr.",

  "error.commandTimedOut": "Zeitüberschreitung beim Befehl.",
  "error.commandFailed": "Befehl fehlgeschlagen.",
  "error.commandExit": "Befehl hat einen Fehler zurückgegeben (Exit-Code {code}).",
  "error.cliExit": "herdr-agy-resume wurde mit Code {code} beendet.",
  "error.cliUnexpectedOutput": "herdr-agy-resume hat eine unerwartete Ausgabe geliefert.",
  "error.installFailed": "Installation fehlgeschlagen. Verwenden Sie den manuellen Befehl unten.",
  "error.installFailedShort": "Installation fehlgeschlagen.",

  "step.checkingPlatform": "Plattform wird geprüft…",
  "step.buildingFor": "Build für {platform}…",
  "step.buildingOn": "Build auf {host} ({platform})…",
  "step.preparingBinary": "Binary wird vorbereitet…",
  "step.downloading": "v{version} wird heruntergeladen…",
  "step.downloadingOn": "v{version} wird auf {host} heruntergeladen…",
  "step.buildingFromRepo": "Build aus dem Repository…",
  "step.buildingFromRepoOn": "Build aus dem Repository auf {host}…",
  "step.installingBinary": "Binary wird installiert…",
  "step.installingBinaryOn": "Binary wird auf {host} installiert…",
  "step.uploadingTo": "Upload nach {host}…",
  "step.configuring": "Hook und Dienst werden konfiguriert…",
  "step.restartingService": "Dienst wird neu gestartet…",

  "install.acquireFailed":
    "herdr-agy-resume für {platform} konnte nicht bezogen werden. Installieren Sie Go oder authentifizieren Sie gh für private Releases.",
  "install.acquireFailedWithNotes":
    "herdr-agy-resume für {platform} konnte nicht bezogen werden: {notes}. Installieren Sie Go oder authentifizieren Sie gh für private Releases.",
  "install.acquireFailedLocal":
    "herdr-agy-resume für {platform} konnte nicht bezogen werden. Installieren Sie Go lokal oder authentifizieren Sie gh für private Releases.",
  "install.acquireFailedLocalWithNotes":
    "herdr-agy-resume für {platform} konnte nicht bezogen werden: {notes}. Installieren Sie Go lokal oder authentifizieren Sie gh für private Releases.",
  "install.binaryFailedLocal": "Binary konnte lokal nicht installiert werden: {detail}",
  "install.binaryFailedOn": "Binary konnte auf {host} nicht installiert werden: {detail}",
  "install.uploadFailed": "Upload des Binarys nach {host} fehlgeschlagen: {detail}",
  "install.verifyFailed":
    "Hochgeladenes Binary hat die Prüfung auf {host} nicht bestanden: {detail}",
  "install.setupFailed": "Binary installiert, aber die Einrichtung ist fehlgeschlagen: {detail}",
  "install.setupDidNotSucceed": "herdr-agy-resume install war nicht erfolgreich.",
  "install.sumsMissing": "Dem heruntergeladenen Release fehlt SHA256SUMS.",
  "install.checksumMissing": "Prüfsumme für {asset} fehlt in SHA256SUMS; Installation abgelehnt.",
  "install.checksumMismatch":
    "Prüfsumme für {asset} stimmt nicht (erwartet {expected}…, erhalten {actual}…); Installation abgelehnt.",
  "install.extractFailed": "{asset} konnte nicht entpackt werden: {detail}",
  "install.noReleaseArchive": "kein Release-Archiv für {asset} gefunden",
  "install.genericInstallError": "Installationsfehler",
  "install.genericUploadError": "Upload-Fehler",
  "install.genericVerifyError": "Prüfungsfehler",
  "install.detectPlatformFailed": "Plattform der Zielmaschine konnte nicht erkannt werden.",
  "install.unsupportedPlatform": "Nicht unterstützte Zielplattform ({platform}).",
  "install.tempDirFailed": "Temporäres Staging-Verzeichnis konnte nicht erstellt werden.",
  "install.sha256Missing":
    "SHA-256-Prüfsumme konnte nicht berechnet werden (sha256sum oder shasum erforderlich).",
  "install.detectWindowsArchFailed": "Lokale Windows-Architektur konnte nicht erkannt werden.",
  "install.unsupportedWindowsArch": "Nicht unterstützte Windows-Architektur ({arch}).",
  "install.sha256WindowsFailed":
    "SHA-256-Prüfsumme konnte nicht über PowerShell Get-FileHash berechnet werden.",
  "install.binaryReusePosixOnly":
    "Wiederverwendung eines Binarys derselben Plattform wird nur für POSIX-Ziele unterstützt.",
  "install.unsafeUploadArgs":
    "Unsichere Leer- oder Steuerzeichen in den hc-Upload-Argumenten unter Windows.",
  "install.remoteWindowsUnsupported":
    "Abschluss auf einem entfernten Windows wird nicht unterstützt.",

  "note.goMissingLocal": "Go-Toolchain lokal nicht gefunden",
  "note.goMissingOn": "Go-Toolchain auf {host} nicht gefunden",
  "note.localBuildFailed": "lokaler Build fehlgeschlagen ({detail})",
  "note.remoteBuildFailed": "entfernter Build fehlgeschlagen ({detail})",
  "note.reuseLocalBinaryFailed": "lokales Binary konnte nicht wiederverwendet werden",
  "note.localReleaseUnavailable": "Release lokal nicht verfügbar ({detail})",
  "note.remoteReleaseUnavailable": "Release entfernt nicht verfügbar ({detail})",
  "note.localRepoBuildFailed": "lokaler Repository-Build fehlgeschlagen ({detail})",
  "note.remoteRepoBuildFailed": "entfernter Repository-Build fehlgeschlagen ({detail})",
  "note.ghFetchFailed": "Repository-Quellcode konnte nicht über gh abgerufen werden",
  "note.ghFetchFailedOn": "Repository-Quellcode konnte auf {host} nicht über gh abgerufen werden",
  "note.ghNotAuthenticated":
    "gh CLI ist für den Zugriff auf private Repositorys nicht authentifiziert",
  "note.ghNotAuthenticatedOn": "gh CLI ist auf {host} nicht authentifiziert",
  "note.stagingFailedOn": "Staging-Verzeichnis auf {host} konnte nicht erstellt werden",
  "note.localStagingFailed": "lokales Staging-Verzeichnis konnte nicht erstellt werden",
  "note.hcMissing": "lokale hc CLI nicht gefunden",
  "note.hcMissingAirGapped": "lokale hc CLI für Offline-Upload nicht gefunden",
  "note.hcUploadFailed": "lokaler hc-Upload fehlgeschlagen ({detail})",
});
