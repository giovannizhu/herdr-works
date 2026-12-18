import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_LOCALE,
  LOCALE_CATALOGS,
  SUPPORTED_LOCALES,
  createTranslator,
  localizeMessage,
  msg,
  normalizeLocale,
  readSharedLocale,
} from "../mods/account-manager/core/i18n.js";
import {
  formatQuotaSummary,
  formatRelativeAge,
  formatResetCountdown,
  formatRetryIn,
  normalizeWindow,
} from "../mods/account-manager/core/quota-format.js";
import {
  TIERS,
  tierFieldLabel,
  tierLabel,
  tierLabelMsg,
  tierPlaceholder,
} from "../mods/account-manager/core/tiers.js";
import { resolveMachineOptions } from "../mods/account-manager/core/machine-store.js";
import {
  BUSY_KEYS,
  formatBusyLabel,
  formatContextLine,
  formatFooterStatus,
  formatMachineOption,
} from "../mods/account-manager/core/view-helpers.js";
import {
  formatCardMeta,
  lastLaunchedTextOf,
  projectCard,
  projectCardBase,
  projectHarnessCards,
  removeAction,
} from "../mods/account-manager/core/cards.js";
import { emptyEndpointDraft, projectEndpointCard, validateEndpointDraft } from "../mods/account-manager/core/endpoint.js";
import {
  linkGatewayState,
  parseLinkModelsOutcome,
  parseLinkPrefsOutcome,
  projectLinkQuota,
  projectMagpieLinkCard,
  projectMagpieSection,
} from "../mods/account-manager/core/magpie-link.js";
import { HARNESS_META } from "../mods/account-manager/core/contract.js";
import { projectSuggestion } from "../mods/account-manager/core/switch-suggestion.js";
import { nativeOverrideNote, projectNativeOverride } from "../mods/account-manager/core/native-override.js";
import { hookInactiveReason, projectBrokenPointer, projectRoutingView } from "../mods/account-manager/core/routing.js";
import {
  TERMINAL_TIMEOUT_MS,
  planEndpointKeyLaunch,
  planMagpieInterfaceLaunch,
  planSignInLaunch,
} from "../mods/account-manager/core/terminal-flows.js";
import { createPanelSessionHarness, fixtureJson, okJson } from "./helpers/panel-session-harness.js";
import {
  classifyTransportFailure,
  fallbackCliError,
  parseCreateOutcome,
  parseEndpointOutcome,
  parseErrorEnvelope,
  parseHookOutcome,
  parseNativeRestoreOutcome,
  parseQuotaOutcome,
  parseRemoveOutcome,
  parseShimOutcome,
  parseStatusOutcome,
  parseSyncOutcome,
  parseUseOutcome,
  routingHookArgs,
  routingShimArgs,
  validateProfileName,
} from "../mods/account-manager/core/contract.js";
import { createPosixShell } from "../mods/account-manager/core/installer-posix.js";
import { describeMissingRelease, installOrUpgradeCli, safeExec } from "../mods/account-manager/core/installer.js";
import { formatSyncNotice } from "../mods/account-manager/core/sync-notice.js";

const MOD_DIR = fileURLToPath(new URL("../mods/account-manager/", import.meta.url));
const I18N_PATH = fileURLToPath(new URL("../mods/account-manager/core/i18n.js", import.meta.url));
const AGY_RESUME_I18N_PATH = fileURLToPath(new URL("../../agy-auto-resume/mods/agy-auto-resume/core/i18n.js", import.meta.url));
const STATUS_BAR_I18N_PATH = fileURLToPath(new URL("../../status-bar-editor/mods/status-bar-editor/core/i18n.js", import.meta.url));
const TRANSLATE_I18N_PATH = fileURLToPath(new URL("../../translate/mods/translate/core/i18n.js", import.meta.url));
const EN = LOCALE_CATALOGS.en;
const placeholders = (template) => [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();
const makeFrTranslator = (overrides) =>
  createTranslator("fr", { catalogs: { en: LOCALE_CATALOGS.en, fr: overrides } });

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "locales") out.push(...sourceFiles(`${path}/`));
    } else if (entry.name.endsWith(".js")) {
      out.push(path);
    }
  }
  return out;
}

test("core/i18n.js is byte-identical to sibling companion mods", () => {
  const own = readFileSync(I18N_PATH);
  assert.deepEqual(own, readFileSync(AGY_RESUME_I18N_PATH), "matches agy-auto-resume core/i18n.js");
  assert.deepEqual(own, readFileSync(STATUS_BAR_I18N_PATH), "matches status-bar-editor core/i18n.js");
  assert.deepEqual(own, readFileSync(TRANSLATE_I18N_PATH), "matches translate core/i18n.js");
});

test("every built-in catalog mirrors en keys, placeholders, and plural pairs", () => {
  assert.deepEqual(
    SUPPORTED_LOCALES.map((entry) => entry.code).sort(),
    Object.keys(LOCALE_CATALOGS).sort(),
  );
  assert.equal(SUPPORTED_LOCALES.length, 8);
  const enKeysRaw = Object.keys(EN);
  const enKeys = [...enKeysRaw].sort();
  assert.deepEqual(enKeysRaw, enKeys, "en.js keys are alphabetically sorted");
  assert.ok(Object.isFrozen(EN), "en catalog is frozen");
  for (const [code, catalog] of Object.entries(LOCALE_CATALOGS)) {
    assert.ok(Object.isFrozen(catalog), `${code} catalog is frozen`);
    assert.deepEqual(Object.keys(catalog), enKeys, `${code} keys match en in alphabetical order`);
    for (const key of enKeys) {
      assert.equal(typeof catalog[key], "string", `${code}:${key} is a string`);
      assert.ok(catalog[key].trim().length > 0, `${code}:${key} is not empty`);
      assert.deepEqual(placeholders(catalog[key]), placeholders(EN[key]), `${code}:${key} placeholders`);
    }
  }
  for (const key of enKeys) {
    if (key.endsWith(".one")) assert.ok(`${key.slice(0, -4)}.other` in EN, `${key} has .other`);
    if (key.endsWith(".other")) assert.ok(`${key.slice(0, -6)}.one` in EN, `${key} has .one`);
  }
});

test("locale follows Arbor's shared Display Language and falls back to en", () => {
  assert.equal(readSharedLocale(null), DEFAULT_LOCALE);
  assert.equal(readSharedLocale({ shared: () => ({ locale: "ja" }) }), "ja");
  assert.equal(readSharedLocale(() => ({ locale: "zh-TW" })), "zh-TW");
  assert.equal(readSharedLocale({ shared: () => null }), "en");
  assert.equal(readSharedLocale({ shared: () => ({ locale: "pt-BR" }) }), "en");
  assert.equal(
    readSharedLocale({
      shared: () => {
        throw new Error("no shared store");
      },
    }),
    "en",
  );
  assert.equal(normalizeLocale(" de "), "de");
});

test("message descriptors nest, join arrays with '; ', pass raw strings verbatim, and handle French 0 -> one", () => {
  const catalogs = {
    en: {
      "test.outer": "Failed: {reason}",
      "test.inner": "item {id}",
      "test.items.one": "{count} item",
      "test.items.other": "{count} items",
    },
    fr: {
      "test.outer": "Échec : {reason}",
      "test.inner": "élément {id}",
      "test.items.one": "{count} élément",
      "test.items.other": "{count} éléments",
    },
  };

  const descriptor = msg("test.outer", {
    reason: [msg("test.inner", { id: "a" }), "raw stderr"],
  });
  assert.equal(localizeMessage("en", descriptor, catalogs), "Failed: item a; raw stderr");
  assert.equal(localizeMessage("fr", descriptor, catalogs), "Échec : élément a; raw stderr");
  assert.equal(localizeMessage("fr", "permission denied", catalogs), "permission denied");
  assert.equal(localizeMessage("fr", null, catalogs), "");

  const fr = createTranslator("fr", { catalogs });
  assert.equal(fr.msg(descriptor), "Échec : élément a; raw stderr");
  assert.equal(fr.count("test.items", 0), "0 élément");
  assert.equal(fr.count("test.items", 1), "1 élément");
  assert.equal(fr.count("test.items", 2), "2 éléments");

  const en = createTranslator("en", { catalogs });
  assert.equal(en.count("test.items", 0), "0 items");
  assert.equal(en.count("test.items", 1), "1 item");
  assert.equal(en.count("test.items", 2), "2 items");
});

test("every referenced key exists in en and no orphan keys remain", () => {
  const referenced = new Set();
  for (const file of sourceFiles(MOD_DIR)) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\b(?:tr|initTr|msg)\(\s*"([a-zA-Z0-9_.-]+)"/g)) referenced.add(m[1]);
    for (const m of src.matchAll(/\b(?:tr|initTr)\.count\(\s*"([a-zA-Z0-9_.-]+)"/g)) {
      referenced.add(`${m[1]}.one`);
      referenced.add(`${m[1]}.other`);
    }
  }
  for (const tier of TIERS) {
    referenced.add(`tier.${tier.key}.label`);
    referenced.add(`tier.${tier.key}.fieldLabel`);
    referenced.add(`tier.${tier.key}.placeholder`);
  }
  for (const key of Object.values(BUSY_KEYS)) referenced.add(key);
  for (const meta of Object.values(HARNESS_META)) {
    referenced.add(meta.defaultSubtitleKey);
    referenced.add(meta.removeConfirmKey);
  }
  for (const field of ["id", "displayName", "baseUrl", "keyEnv"]) referenced.add(`endpoint.field.${field}`);
  for (const field of ["id", "displayName", "keyEnv"]) referenced.add(`endpoint.placeholder.${field}`);
  for (const key of referenced) assert.ok(key in EN, `missing en key: ${key}`);
  const orphans = Object.keys(EN).filter((key) => !referenced.has(key));
  assert.deepEqual(orphans, [], `orphan en keys: ${orphans.join(", ")}`);
});

test("quota-format functions translate durations, ages, windows, and summaries via tr", () => {
  const now = 1_893_460_000_000;
  const fr = makeFrTranslator({
    "time.now": "maintenant",
    "time.ltMinute": "<1 min",
    "time.minutes": "{m} min",
    "time.hoursMinutes": "{h} h {m} min",
    "time.hours": "{h} h",
    "time.daysHours": "{d} j {h} h",
    "time.days": "{d} j",
    "time.justNow": "à l’instant",
    "time.minutesAgo": "il y a {m} min",
    "time.hoursAgo": "il y a {h} h",
    "time.daysAgo": "il y a {d} j",
    "quota.stale": "Démarrez une session pour actualiser",
    "quota.rateLimited": "Limité · réessayer dans {duration}",
    "quota.authExpired": "Session expirée",
    "quota.notSignedIn": "Non connecté",
    "quota.unavailable": "Quota indisponible",
    "quota.error.timeout": "Délai dépassé pour le quota",
    "quota.error.network": "Quota indisponible (erreur réseau)",
    "quota.error.invalid": "Réponse de quota invalide",
    "quota.error.code": "Erreur de quota ({code})",
  });

  assert.equal(formatResetCountdown(now - 5_000, now, fr), "maintenant");
  assert.equal(formatResetCountdown(now + 30_000, now, fr), "<1 min");
  assert.equal(formatResetCountdown(now + 42 * 60_000, now, fr), "42 min");
  assert.equal(formatResetCountdown(now + (1 * 60 + 42) * 60_000, now, fr), "1 h 42 min");
  assert.equal(formatResetCountdown(now + 3 * 3_600_000, now, fr), "3 h");
  assert.equal(formatResetCountdown(now + (4 * 24 + 6) * 3_600_000, now, fr), "4 j 6 h");
  assert.equal(formatResetCountdown(now + 2 * 24 * 3_600_000, now, fr), "2 j");

  assert.equal(formatRetryIn(null, now, fr), "10 min");
  assert.equal(formatRetryIn(now + 20_000, now, fr), "<1 min");
  assert.equal(formatRetryIn(now + 90 * 60_000, now, fr), "1 h 30 min");
  assert.equal(formatRetryIn(now + 2 * 3_600_000, now, fr), "2 h");

  assert.equal(formatRelativeAge(now - 10_000, now, fr), "à l’instant");
  assert.equal(formatRelativeAge(now - 2 * 60_000, now, fr), "il y a 2 min");
  assert.equal(formatRelativeAge(now - 75 * 60_000, now, fr), "il y a 1 h");
  assert.equal(formatRelativeAge(now - 48 * 3_600_000, now, fr), "il y a 2 j");

  const due = normalizeWindow({ id: "5h", label: "5h", usedPct: 50, resetsAt: now - 1_000 }, now, fr);
  assert.equal(due.resetText, "maintenant");
  assert.equal(due.resetsNow, true);

  const future = normalizeWindow({ id: "5h", label: "5h", usedPct: 50, resetsAt: now + 3_600_000 }, now, fr);
  assert.equal(future.resetText, "1 h");
  assert.equal(future.resetsNow, false);

  const noReset = normalizeWindow({ id: "5h", label: "5h", usedPct: 50, resetsAt: null }, now, fr);
  assert.equal(noReset.resetsNow, false);

  const stale = formatQuotaSummary(
    { status: "stale", windows: [], lastValidWindows: [{ id: "5h", label: "5h", usedPct: 60, resetsAt: now - 5_000 }] },
    now,
    fr,
  );
  assert.equal(stale.subtitle, "Démarrez une session pour actualiser");
  assert.equal(stale.windows[0].resetText, "maintenant");
  assert.equal(stale.windows[0].resetsNow, true);

  assert.equal(
    formatQuotaSummary({ status: "rate_limited", windows: [], backoffUntil: now + 120_000 }, now, fr).subtitle,
    "Limité · réessayer dans 2 min",
  );
  assert.equal(
    formatQuotaSummary({ status: "unavailable", errorCode: "auth_expired" }, now, fr).subtitle,
    "Session expirée",
  );
  assert.equal(
    formatQuotaSummary({ status: "unavailable", errorCode: "not_signed_in" }, now, fr).subtitle,
    "Non connecté",
  );
  assert.equal(
    formatQuotaSummary({ status: "unavailable" }, now, fr).subtitle,
    "Quota indisponible",
  );
  assert.equal(
    formatQuotaSummary({ status: "error", errorCode: "timeout" }, now, fr).subtitle,
    "Délai dépassé pour le quota",
  );
  assert.equal(
    formatQuotaSummary({ status: "error", errorCode: "network_error" }, now, fr).subtitle,
    "Quota indisponible (erreur réseau)",
  );
  assert.equal(
    formatQuotaSummary({ status: "error", errorCode: "invalid_response" }, now, fr).subtitle,
    "Réponse de quota invalide",
  );
  assert.equal(
    formatQuotaSummary({ status: "error", errorCode: "http_502" }, now, fr).subtitle,
    "Erreur de quota (http_502)",
  );
  assert.equal(
    formatQuotaSummary({ status: "error" }, now, fr).subtitle,
    "Quota indisponible",
  );
});

test("provider-quota translates notes and forwards tr to normalized windows", () => {
  const now = 1_893_460_000_000;
  const fr = makeFrTranslator({
    "time.now": "maintenant",
    "linkQuota.notAvailable": "Solde non disponible",
    "linkQuota.timedOut": "Délai dépassé pour le solde",
    "linkQuota.failed": "Échec de la vérification du solde",
    "linkQuota.unavailable": "Solde indisponible",
  });

  const unsup = projectLinkQuota({ status: "unsupported", windows: [] }, now, fr);
  assert.equal(unsup.note, "Solde non disponible");

  const timedOut = projectLinkQuota(
    {
      status: "error",
      errorCode: "timeout",
      lastValidWindows: [{ id: "5h", label: "5h", usedPct: 30, resetsAt: now }],
    },
    now,
    fr,
  );
  assert.equal(timedOut.note, "Délai dépassé pour le solde");
  assert.equal(timedOut.windows[0].resetText, "maintenant");
  assert.equal(timedOut.windows[0].resetsNow, true);

  assert.equal(projectLinkQuota({ status: "error", errorCode: "bad_gw" }, now, fr).note, "Échec de la vérification du solde");
  assert.equal(projectLinkQuota({ status: "unavailable" }, now, fr).note, "Solde indisponible");
});

test("tiers keeps canonical English TIERS and translates labels, fieldLabels, placeholders, and messages", () => {
  assert.equal(TIERS[0].label, "Main");
  assert.equal(TIERS[0].fieldLabel, "Main model");
  assert.equal(TIERS[0].placeholder, "model id (optional)");

  const fr = makeFrTranslator({
    "tier.main.label": "Principal",
    "tier.main.fieldLabel": "Modèle principal",
    "tier.main.placeholder": "id du modèle (optionnel)",
    "tier.subagent.label": "Sous-agent",
    "tier.subagent.fieldLabel": "Sous-agents",
    "tier.subagent.placeholder": "id du modèle pour sous-agents",
  });

  assert.equal(tierLabel("main"), "Main");
  assert.equal(tierLabel("main", fr), "Principal");
  assert.equal(tierLabel("subagent", fr), "Sous-agent");
  assert.equal(tierLabel("unknown", fr), "unknown");

  assert.equal(tierFieldLabel("main"), "Main model");
  assert.equal(tierFieldLabel("main", fr), "Modèle principal");
  assert.equal(tierFieldLabel("unknown", fr), "unknown");

  assert.equal(tierPlaceholder("main"), "model id (optional)");
  assert.equal(tierPlaceholder("main", fr), "id du modèle (optionnel)");
  assert.equal(tierPlaceholder("unknown", fr), "");

  assert.deepEqual(tierLabelMsg("opus"), msg("tier.opus.label"));
  assert.equal(tierLabelMsg("custom"), "custom");
});

test("machines and view-helpers localize labels, busy states, counts, footer, meta, and machine options", () => {
  const fr = makeFrTranslator({
    "machine.local": "Local (FR)",
    "machine.loading": "Chargement…",
    "machine.offline": "Hors ligne",
    "busy.checking": "Vérification…",
    "busy.creating": "Création…",
    "busy.syncing": "Synchronisation…",
    "busy.switching": "Changement…",
    "busy.removing": "Suppression…",
    "busy.updating": "Mise à jour…",
    "busy.saving": "Enregistrement…",
    "busy.restoring": "Restauration…",
    "busy.working": "Traitement…",
    "accounts.contextLine": "{harness} · {count}",
    "accounts.count.one": "{count} compte",
    "accounts.count.other": "{count} comptes",
    "footer.autoOn": "Auto activé",
    "footer.autoOff": "Auto désactivé",
    "footer.quotaUpdated": "Quota mis à jour {age} · {auto}",
    "footer.quotaNotFetched": "Quota pas encore récupéré · {auto}",
    "card.notSignedIn": "Non connecté",
    "card.liveCount": "{count} actif",
  });

  const opts = resolveMachineOptions(
    [
      { name: null, layout: "ready" },
      { name: "vps", layout: "loading" },
    ],
    fr,
  );
  assert.deepEqual(opts[0], { key: "local", machine: null, label: "Local (FR)", layout: "ready" });
  assert.equal(opts[1].label, "vps");

  assert.equal(formatBusyLabel("status", fr), "Vérification…");
  assert.equal(formatBusyLabel("quota", fr), "Vérification…");
  assert.equal(formatBusyLabel("create", fr), "Création…");
  assert.equal(formatBusyLabel("sync", fr), "Synchronisation…");
  assert.equal(formatBusyLabel("use", fr), "Changement…");
  assert.equal(formatBusyLabel("remove", fr), "Suppression…");
  assert.equal(formatBusyLabel("shim", fr), "Mise à jour…");
  assert.equal(formatBusyLabel("endpoint", fr), "Enregistrement…");
  assert.equal(formatBusyLabel("native", fr), "Restauration…");
  assert.equal(formatBusyLabel("native"), "Restoring…");
  assert.equal(formatBusyLabel("unknown-op", fr), "Traitement…");
  assert.equal(formatBusyLabel("unknown-op"), "Working…");

  // French 0 -> .one plural rule!
  assert.equal(formatContextLine({ activeHarness: { displayName: "Claude Code", accountCount: 0 } }, fr), "Claude Code · 0 compte");
  assert.equal(formatContextLine({ activeHarness: { displayName: "Claude Code", accountCount: 1 } }, fr), "Claude Code · 1 compte");
  assert.equal(formatContextLine({ activeHarness: { displayName: "Claude Code", accountCount: 3 } }, fr), "Claude Code · 3 comptes");

  assert.equal(
    formatFooterStatus({ lastQuotaAge: "il y a 2 min", settings: { autoQuota: true } }, fr),
    "Quota mis à jour il y a 2 min · Auto activé",
  );
  assert.equal(
    formatFooterStatus({ lastQuotaAge: "", settings: { autoQuota: false } }, fr),
    "Quota pas encore récupéré · Auto désactivé",
  );

  assert.equal(formatCardMeta({ kind: "oauth-profile", isSignedIn: false, liveSessionCount: 0 }, fr), "Non connecté");
  assert.equal(formatCardMeta({ kind: "oauth-profile", isSignedIn: true, plan: "Pro", liveSessionCount: 2 }, fr), "Pro · 2 actif");
  assert.equal(formatCardMeta({ kind: "api-endpoint", isSignedIn: false, liveSessionCount: 0 }, fr), "API · 0 actif");
  assert.equal(formatCardMeta({ kind: "magpie-link", effort: "high", liveSessionCount: 2 }, fr), "effort high · 2 actif");

  assert.deepEqual(
    formatMachineOption({ key: "local", machine: null, label: "Local", layout: "ready" }, fr),
    { key: "local", machine: null, label: "Local (FR)", statusText: "", isLoading: false, isOffline: false },
  );
  assert.deepEqual(
    formatMachineOption({ key: "local", machine: null, layout: "ready" }, fr),
    { key: "local", machine: null, label: "Local (FR)", statusText: "", isLoading: false, isOffline: false },
  );
  assert.deepEqual(
    formatMachineOption({ key: "vps", machine: "vps", label: "vps", layout: "loading" }, fr),
    { key: "vps", machine: "vps", label: "vps", statusText: "Chargement…", isLoading: true, isOffline: false },
  );
  assert.deepEqual(
    formatMachineOption({ key: "box", machine: "box", label: "box", layout: "unavailable" }, fr),
    { key: "box", machine: "box", label: "box", statusText: "Hors ligne", isLoading: false, isOffline: true },
  );
});

test("card projections (base, subscription, endpoint, magpie-link, cards) translate via tr", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  const fr = makeFrTranslator({
    "time.justNow": "à l’instant",
    "time.minutesAgo": "il y a {m} min",
    "card.lastLaunched": "Dernier lancement {age}",
    "card.liveCount": "{count} actif",
    "card.notSignedIn": "Non connecté",
    "magpie.effortValue": "effort {effort}",
    "action.remove": "Supprimer",
    "action.removeConfirm": "Supprimer ?",
    "action.signIn": "Se connecter…",
    "action.waitingForSignIn": "En attente de connexion…",
    "action.setKey": "Définir la clé…",
    "action.waitingForKey": "En attente de la clé…",
    "action.replaceKey": "Remplacer la clé…",
    "subscription.defaultSubtitle": "Défaut (~/.claude)",
    "subscription.isolatedSubtitle": "Profil isolé prêt",
    "subscription.removeConfirm": "~/.claude n’est pas modifié. Ce profil et sa connexion Keychain seront supprimés.",
    "quota.stale": "Démarrez une session pour actualiser",
    "endpoint.meta": "API · {live}",
    "endpoint.keyFromEnv": "Clé depuis ${env}",
    "endpoint.keyInKeychain": "Clé dans Keychain",
    "endpoint.keyStored": "Clé enregistrée",
    "endpoint.noKeyYet": "Aucune clé",
    "endpoint.tiersMapped.one": "{count} niveau défini",
    "endpoint.tiersMapped.other": "{count} niveaux définis",
    "endpoint.effortValue": "effort {effort}",
    "endpoint.defaultModels": "Modèles par défaut du Harness",
    "endpoint.removeConfirm": "~/.claude n’est pas modifié. Ce point d’accès et sa clé seront supprimés.",
    "tier.main.label": "Principal",
    "tier.sonnet.label": "Sonnet (FR)",
    "linkQuota.notAvailable": "Solde non disponible",
    "magpie.gatewayRunning": "Passerelle active",
    "magpie.gatewayNotRunning": "Passerelle inactive",
    "magpie.launchSettingsMissing": "Paramètres Magpie manquants",
    "magpie.unavailable": "Magpie indisponible",
    "magpie.filesUnreadable": "Les fichiers de Magpie n’ont pas pu être lus.",
    "magpie.somePresetsSkipped": "Certains Presets ignorés",
    "magpie.orphanLive": "Preset disparu dans Magpie · {count} actif",
    "magpie.orphanKept": "Preset disparu dans Magpie · dossier conservé",
  });

  // card-base
  assert.equal(lastLaunchedTextOf({ lastLaunchedAt: "2026-12-16T11:55:00Z" }, now, fr), "Dernier lancement il y a 5 min");
  const baseLive = projectCardBase(
    { id: "work", capabilities: { canRemove: true }, liveSessions: [{ pid: 1 }, { pid: 2 }], lastLaunchedAt: "2026-12-16T11:59:50Z" },
    { kind: "oauth-profile", now, tr: fr },
  );
  assert.equal(baseLive.fields.lastLaunchedText, "Dernier lancement à l’instant");
  const rmDisabled = removeAction(baseLive, "confirm", fr);
  assert.equal(rmDisabled.label, "Supprimer");
  assert.equal(rmDisabled.disabledHint, "2 actif");
  assert.equal(rmDisabled.liveSessionCount, 2);

  const baseArmed = projectCardBase(
    { id: "work", capabilities: { canRemove: true }, liveSessions: [] },
    { kind: "oauth-profile", armedRemoveId: "work", now, tr: fr },
  );
  assert.equal(removeAction(baseArmed, "confirm", fr).label, "Supprimer ?");

  // subscription card via cards.js
  const defSub = projectCard(
    { id: "default", isDefault: true, loggedIn: false, capabilities: { canSignIn: true } },
    { signingInAccountId: "default", now, tr: fr },
  );
  assert.equal(defSub.identitySubtitle, "Défaut (~/.claude)");
  assert.equal(defSub.metaText, "Non connecté");
  assert.equal(defSub.actions.signIn.label, "En attente de connexion…");

  const isoSub = projectCard(
    {
      id: "work",
      isDefault: false,
      loggedIn: true,
      status: "ready",
      capabilities: { canSignIn: true, canRemove: true },
      lastLaunchedAt: "2026-12-16T11:55:00Z",
    },
    { quotaEntry: { status: "stale", windows: [] }, now, tr: fr },
  );
  assert.equal(isoSub.lastLaunchedText, "Dernier lancement il y a 5 min");
  assert.equal(isoSub.metaText, "0 actif");
  assert.equal(isoSub.quota.subtitle, "Démarrez une session pour actualiser");
  assert.equal(isoSub.actions.remove.confirmCopy, "~/.claude n’est pas modifié. Ce profil et sa connexion Keychain seront supprimés.");
  assert.equal(isoSub.actions.remove.liveSessionCount, 0);

  const unsignedSub = projectCard(
    { id: "work2", isDefault: false, loggedIn: false, capabilities: { canSignIn: true } },
    { now, tr: fr },
  );
  assert.equal(unsignedSub.identitySubtitle, "Profil isolé prêt");
  assert.equal(unsignedSub.metaText, "Non connecté");
  assert.equal(unsignedSub.actions.signIn.label, "Se connecter…");

  // endpoint-card
  const epPending = projectEndpointCard(
    {
      id: "ep1",
      status: "needs_key",
      capabilities: { canRemove: true },
      endpoint: { displayName: "Relay", baseUrl: "https://ep.example", models: { main: "m1", opus: "m2", sonnet: "m3" }, effort: "xhigh", keySource: "stored", keyState: "missing" },
    },
    { now, tr: fr },
  );
  assert.equal(epPending.metaText, "API · 0 actif");
  assert.equal(epPending.endpoint.keyLine, "Aucune clé");
  assert.equal(epPending.endpoint.modelsLine, "m1 · 2 niveaux définis · effort xhigh");
  assert.equal(epPending.actions.setKey.label, "Définir la clé…");
  assert.equal(epPending.actions.remove.confirmCopy, "~/.claude n’est pas modifié. Ce point d’accès et sa clé seront supprimés.");

  const epKeychain = projectEndpointCard(
    {
      id: "ep2",
      status: "ready",
      capabilities: {},
      endpoint: { baseUrl: "https://ep.example", models: { opus: "m2" }, effort: "", keySource: "stored", keyState: "stored", keyStore: "keychain" },
    },
    { settingKeyAccountId: "ep2", now, tr: fr },
  );
  assert.equal(epKeychain.endpoint.keyLine, "Clé dans Keychain");
  assert.equal(epKeychain.endpoint.modelsLine, "1 niveau défini");
  assert.equal(epKeychain.actions.setKey.label, "En attente de la clé…");

  const epEnv = projectEndpointCard(
    {
      id: "ep3",
      status: "ready",
      capabilities: {},
      endpoint: { baseUrl: "https://ep.example", models: {}, effort: "", keySource: "env", keyEnv: "MY_KEY", keyState: "env" },
    },
    { now, tr: fr },
  );
  assert.equal(epEnv.endpoint.keyLine, "Clé depuis $MY_KEY");
  assert.equal(epEnv.endpoint.modelsLine, "Modèles par défaut du Harness");

  const epStored = projectEndpointCard(
    {
      id: "ep4",
      status: "ready",
      capabilities: {},
      endpoint: { baseUrl: "https://ep.example", models: {}, effort: "", keySource: "stored", keyState: "stored", keyStore: "file" },
    },
    { now, tr: fr },
  );
  assert.equal(epStored.endpoint.keyLine, "Clé enregistrée");
  assert.equal(epStored.actions.setKey.label, "Remplacer la clé…");

  // magpie-link + cards (gateway state is projected internally)
  const linkCard = projectMagpieLinkCard(
    {
      id: "magpie-a",
      kind: "magpie-link",
      capabilities: { canLaunchTab: true },
      magpie: { preset: "a", mapping: { main: "p/m1", sonnet: "p/m2" }, overrides: { sonnet: "p/m2" } },
    },
    {
      quotaEntry: { status: "unsupported", windows: [] },
      magpie: { state: "available", gateway: "unreachable" },
      now,
      tr: fr,
    },
  );
  assert.equal(linkCard.mapping[0].tier, "Principal");
  assert.equal(linkCard.mapping[1].tier, "Sonnet (FR)");
  assert.equal(linkCard.tiers[0].tier, "Principal");
  assert.equal(linkCard.quota.note, "Solde non disponible");
  assert.equal(linkCard.gateway.label, "Passerelle inactive");
  assert.equal(linkCard.actions.newTab.disabled, true);

  assert.equal(linkGatewayState({ state: "available", gateway: "reachable" }, fr).label, "Passerelle active");
  assert.equal(linkGatewayState({ state: "available", gateway: "unreachable" }, fr).label, "Passerelle inactive");
  assert.equal(linkGatewayState({ state: "available", gateway: "unknown", launchSettings: "missing" }, fr).label, "Paramètres Magpie manquants");

  const harness = {
    activeAccount: "default",
    magpie: {
      state: "unavailable",
      detail: "",
      orphans: [
        { id: "magpie-g1", preset: "g1", liveSessions: [] },
        { id: "magpie-g2", preset: "g2", liveSessions: [{ pid: 99 }] },
      ],
    },
    accounts: [
      {
        id: "magpie-a",
        kind: "magpie-link",
        capabilities: { canLaunchTab: true },
        magpie: { preset: "a", mapping: { main: "p/m1" } },
      },
    ],
  };
  const secUnavailable = projectMagpieSection(harness, { armedRemoveId: "magpie-g1", tr: fr });
  assert.equal(secUnavailable.unavailable.label, "Magpie indisponible");
  assert.equal(secUnavailable.unavailable.detail, "Les fichiers de Magpie n’ont pas pu être lus.");
  assert.equal(secUnavailable.orphans[0].note, "Preset disparu dans Magpie · dossier conservé");
  assert.equal(secUnavailable.orphans[0].remove.label, "Supprimer ?");
  assert.equal(secUnavailable.orphans[1].note, "Preset disparu dans Magpie · 1 actif");
  assert.equal(secUnavailable.orphans[1].remove.label, "Supprimer");

  // Raw magpie.detail stays verbatim
  const secRawDetail = projectMagpieSection(
    { magpie: { state: "available", detail: 'Skipped "gamma"', orphans: [] } },
    { tr: fr },
  );
  assert.equal(secRawDetail.notice.label, "Certains Presets ignorés");
  assert.equal(secRawDetail.notice.detail, 'Skipped "gamma"');

  const cards = projectHarnessCards(
    {
      ...harness,
      magpie: { state: "available", gateway: "reachable", orphans: [] },
    },
    { tr: fr },
  );
  assert.equal(cards[0].mapping[0].tier, "Principal");
  assert.equal(cards[0].gateway.label, "Passerelle active");
});

test("switch-suggestion translates Default before label, formats countdown, and exposes resetsNow", () => {
  const now = 1_893_460_000_000;
  const fr = makeFrTranslator({
    "account.default": "Par défaut",
    "time.now": "maintenant",
    "time.hours": "{h} h",
  });

  // Even when the engine sets `label: "Default"` on the Default Account, isDefault wins.
  const harness = {
    id: "claude",
    activeAccount: "default",
    accounts: [
      { id: "default", isDefault: true, label: "Default" },
      { id: "acc2", isDefault: false, label: "Work Pro" },
    ],
  };
  const due = projectSuggestion(
    harness,
    { fromAccount: "default", toAccount: "acc2", toUsedPct: 10, window: { id: "5h", label: "5h", usedPct: 92, resetsAt: now - 1_000 } },
    { machine: "local", dismissals: [], now, tr: fr },
  );
  assert.equal(due.fromLabel, "Par défaut");
  assert.equal(due.toLabel, "Work Pro");
  assert.equal(due.resetText, "maintenant");
  assert.equal(due.resetsNow, true);

  // Also when `to` is Default with `label: "Default"`.
  const toDefault = projectSuggestion(
    { ...harness, activeAccount: "acc2" },
    { fromAccount: "acc2", toAccount: "default", toUsedPct: 5, window: { id: "5h", label: "5h", usedPct: 95, resetsAt: now + 7_200_000 } },
    { machine: "local", dismissals: [], now, tr: fr },
  );
  assert.equal(toDefault.fromLabel, "Work Pro");
  assert.equal(toDefault.toLabel, "Par défaut");
  assert.equal(toDefault.resetText, "2 h");
  assert.equal(toDefault.resetsNow, false);

  const noReset = projectSuggestion(
    harness,
    { fromAccount: "default", toAccount: "acc2", toUsedPct: 10, window: { id: "5h", label: "5h", usedPct: 92, resetsAt: null } },
    { machine: "local", dismissals: [], now, tr: fr },
  );
  assert.equal(noReset.resetsNow, false);
});

test("native-override and routing translate via tr while keeping raw CLI details verbatim", () => {
  const fr = makeFrTranslator({
    "nativeOverride.text": "Les clés de routage dans les paramètres natifs prennent le relais.",
    "nativeOverride.defaultFile": "le fichier settings.json natif",
    "nativeOverride.guidance": "Supprimez ces clés de {file} :\n{keys}",
    "nativeOverride.routingNote.one": "{file} définit une clé de routage, donc Défaut ignore son abonnement.",
    "nativeOverride.routingNote.other": "{file} définit {count} clés de routage, donc Défaut ignore son abonnement.",
    "routing.explicitOnly.title": "Explicite uniquement",
    "routing.explicitOnly.subtitle": "Lancez via Account Manager ou herdr-accounts run.",
    "routing.shellHookInactive.title": "Hook shell inactif ({shell})",
    "routing.shellHookInactive.subtitle": "Un nouveau shell n’exécute pas le hook `claude`.",
    "routing.shellHookActive.title": "Hook shell actif ({shell})",
    "routing.shellHookActive.subtitle": "Le `claude` simple suit le pointeur actif.",
    "routing.shimActive.title": "Shim PATH actif",
    "routing.shimActive.subtitle": "Le `claude` simple pointe vers le shim géré.",
    "routing.shimShadowed.title": "Shim PATH masqué",
    "routing.shimShadowed.subtitle": "Un autre binaire `claude` apparaît avant dans PATH.",
    "routing.pointerUnresolved.title": "Pointeur actif non résolu",
    "routing.pointerUnresolved.subtitle": "Les lancements routés sont refusés.",
    "routing.nativeOverride.title": "Compte par défaut surchargé",
    "routing.nativeOverride.subtitle": "Les nouvelles sessions utilisent les paramètres natifs.",
    "routing.brokenPointer.useDefault": "Utiliser Défaut",
  });

  const ovDefaultFile = projectNativeOverride(
    { isDefault: true, nativeOverride: { settingsFile: "", keys: ["env.ANTHROPIC_BASE_URL"], restore: "magpie" } },
    fr,
  );
  assert.equal(ovDefaultFile.text, "Les clés de routage dans les paramètres natifs prennent le relais.");
  assert.equal(ovDefaultFile.guidance, "Supprimez ces clés de le fichier settings.json natif :\nenv.ANTHROPIC_BASE_URL");

  const oneKeyNote = nativeOverrideNote(
    { accounts: [{ isDefault: true, nativeOverride: { settingsFile: "", keys: ["model"] } }] },
    fr,
  );
  assert.equal(oneKeyNote, "le fichier settings.json natif définit une clé de routage, donc Défaut ignore son abonnement.");

  const twoKeysNote = nativeOverrideNote(
    { accounts: [{ isDefault: true, nativeOverride: { settingsFile: "/Users/dev/.claude/settings.json", keys: ["k1", "k2"] } }] },
    fr,
  );
  assert.equal(twoKeysNote, "/Users/dev/.claude/settings.json définit 2 clés de routage, donc Défaut ignore son abonnement.");

  const explicit = projectRoutingView({ routing: { mode: "explicit-only" } }, fr);
  assert.equal(explicit.title, "Explicite uniquement");
  assert.equal(explicit.subtitle, "Lancez via Account Manager ou herdr-accounts run.");

  const hookInactive = projectRoutingView({ routing: { mode: "shell-init", shell: "zsh", shellProbed: true, shellHookActive: false } }, fr);
  assert.equal(hookInactive.title, "Hook shell inactif (zsh)");
  assert.equal(hookInactive.subtitle, "Un nouveau shell n’exécute pas le hook `claude`.");

  const hookActive = projectRoutingView({ routing: { mode: "shell-init", shell: "bash", shellProbed: true, shellHookActive: true } }, fr);
  assert.equal(hookActive.title, "Hook shell actif (bash)");
  assert.equal(hookActive.subtitle, "Le `claude` simple suit le pointeur actif.");

  const shimOk = projectRoutingView({ routing: { mode: "shim", healthy: true } }, fr);
  assert.equal(shimOk.title, "Shim PATH actif");
  assert.equal(shimOk.subtitle, "Le `claude` simple pointe vers le shim géré.");

  const shimShadowedDefault = projectRoutingView({ routing: { mode: "shim", healthy: false } }, fr);
  assert.equal(shimShadowedDefault.title, "Shim PATH masqué");
  assert.equal(shimShadowedDefault.subtitle, "Un autre binaire `claude` apparaît avant dans PATH.");

  const shimShadowedRaw = projectRoutingView({ routing: { mode: "shim", healthy: false, warningDetail: "/usr/local/bin/claude wins" } }, fr);
  assert.equal(shimShadowedRaw.subtitle, "/usr/local/bin/claude wins");

  const ptrUnresolved = projectRoutingView({ routing: { mode: "explicit-only", warningCode: "pointer_unresolved" } }, fr);
  assert.equal(ptrUnresolved.title, "Pointeur actif non résolu");
  assert.equal(ptrUnresolved.subtitle, "Les lancements routés sont refusés.");

  const overridden = projectRoutingView(
    { routing: { mode: "shell-init", shell: "zsh" }, accounts: [{ isDefault: true, nativeOverride: { settingsFile: "/s.json", keys: ["k1"] } }] },
    fr,
  );
  assert.equal(overridden.title, "Compte par défaut surchargé");
  assert.equal(overridden.subtitle, "Les nouvelles sessions utilisent les paramètres natifs.");
  assert.equal(overridden.nativeOverride, "/s.json définit une clé de routage, donc Défaut ignore son abonnement.");

  const broken = projectBrokenPointer({ activePointer: { state: "unresolved", value: "/ghost", detail: "raw cli detail" } }, fr);
  assert.equal(broken.detail, "raw cli detail");
  assert.deepEqual(broken.recovery, { accountId: "default", label: "Utiliser Défaut" });
});

test("launch planners translate Sign-in and Set-key tab names while keeping Magpie verbatim", () => {
  const fr = makeFrTranslator({
    "launch.signInTab": "Connexion · {id}",
    "launch.setKeyTab": "Définir la clé · {id}",
  });
  const spaces = [{ id: "s1", folder: "/Users/dev/app", machine: null, active: true }];
  const focused = { space: "s1" };

  const signIn = planSignInLaunch({ accountId: "work", spaces, focused, tr: fr });
  assert.equal(signIn.args.name, "Connexion · work");

  const setKey = planEndpointKeyLaunch({ accountId: "relay", spaces, focused, tr: fr });
  assert.equal(setKey.args.name, "Définir la clé · relay");

  const magpie = planMagpieInterfaceLaunch({ spaces, focused });
  assert.equal(magpie.args.name, "Magpie");
});

test("controller getSnapshot forwards tr everywhere and launch actions query getLocale", async () => {
  const now = 1_893_460_000_000;
  const fr = makeFrTranslator({
    "machine.local": "Local (FR)",
    "account.default": "Par défaut",
    "time.now": "maintenant",
    "time.justNow": "à l’instant",
    "card.lastLaunched": "Dernier lancement {age}",
    "subscription.isolatedSubtitle": "Profil isolé prêt",
    "action.signIn": "Se connecter…",
    "routing.explicitOnly.title": "Explicite uniquement",
    "routing.explicitOnly.subtitle": "Lancez via Account Manager.",
    "routing.pointerUnresolved.title": "Pointeur actif non résolu",
    "routing.pointerUnresolved.subtitle": "Les lancements routés sont refusés.",
    "routing.brokenPointer.useDefault": "Utiliser Défaut",
    "magpie.gatewayNotRunning": "Passerelle inactive",
    "magpie.orphanKept": "Preset disparu dans Magpie · dossier conservé",
    "tier.main.label": "Principal",
    "linkQuota.notAvailable": "Solde non disponible",
  });

  let pointerBroken = false;
  const makeStatusDoc = () => ({
    schemaVersion: 1,
    cliVersion: "0.1.0",
    platform: "macos",
    harnesses: {
      claude: {
        id: "claude",
        displayName: "Claude Code",
        installed: true,
        activeAccount: "default",
        activePointer: pointerBroken
          ? { state: "unresolved", value: "/ghost", detail: "missing" }
          : { state: "ok", value: "default", detail: "" },
        routing: pointerBroken
          ? { mode: "explicit-only", healthy: false, warningCode: "pointer_unresolved" }
          : { mode: "explicit-only", healthy: true, warningCode: null },
        magpie: {
          state: "available",
          detail: "",
          launchSettings: "ok",
          gateway: "unreachable",
          orphans: [{ id: "magpie-gone", preset: "gone", configDir: "/tmp/g", liveSessions: [] }],
        },
        accounts: [
          {
            id: "default",
            kind: "oauth-profile",
            label: "Default",
            isDefault: true,
            status: "ready",
            loggedIn: true,
            capabilities: { canSetDefault: true, canLaunchTab: true, canSignIn: true, canSync: false, canRemove: false, canProbeQuota: true },
            liveSessions: [],
          },
          {
            id: "work",
            kind: "oauth-profile",
            label: "work",
            isDefault: false,
            status: "needs_auth",
            loggedIn: false,
            capabilities: { canSetDefault: true, canLaunchTab: true, canSignIn: true, canSync: true, canRemove: true, canProbeQuota: true },
            liveSessions: [],
          },
          {
            id: "magpie-a",
            kind: "magpie-link",
            label: "alpha",
            isDefault: false,
            status: "ready",
            loggedIn: false,
            capabilities: { canSetDefault: true, canLaunchTab: true, canSignIn: false, canSync: false, canRemove: false, canProbeQuota: false },
            liveSessions: [],
            magpie: { preset: "alpha", mapping: { main: "acme/model-a" }, effort: "" },
          },
          {
            id: "ep1",
            kind: "api-endpoint",
            label: "ep1",
            isDefault: false,
            status: "needs_key",
            loggedIn: false,
            capabilities: { canSetDefault: true, canLaunchTab: false, canSignIn: false, canSync: false, canRemove: true, canProbeQuota: false },
            liveSessions: [],
            endpoint: { baseUrl: "https://ep.example", models: {}, keySource: "stored", keyState: "missing" },
          },
        ],
        suggestion: {
          fromAccount: "default",
          toAccount: "work",
          toUsedPct: 0,
          window: { id: "5h", label: "5h", usedPct: 95, resetsAt: now - 1_000 },
        },
      },
    },
  });
  const quotaDoc = {
    schemaVersion: 1,
    fetchedAt: now - 5_000,
    harnesses: {
      claude: {
        accounts: [
          { id: "default", status: "ok", windows: [{ id: "5h", label: "5h", usedPct: 95, resetsAt: now - 1_000 }] },
          { id: "magpie-a", source: "magpie", status: "unsupported", windows: [] },
        ],
        suggestion: {
          fromAccount: "default",
          toAccount: "work",
          toUsedPct: 0,
          window: { id: "5h", label: "5h", usedPct: 95, resetsAt: now - 1_000 },
        },
      },
    },
  };

  let localeReads = 0;
  const h = createPanelSessionHarness({
    now,
    spaces: [{ id: "s1", name: "app", folder: "/Users/dev/app", machine: null, active: true }],
    focused: { space: "s1" },
    getLocale: () => {
      localeReads += 1;
      return "fr";
    },
    exec: async (_cmd, args) => {
      if (args[0] === "status") return okJson(makeStatusDoc());
      if (args[0] === "quota") return okJson(quotaDoc);
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });

  await h.session.start();
  const snap = h.session.getSnapshot(fr);

  assert.equal(snap.machineOptions[0].label, "Local (FR)");
  assert.equal(snap.lastQuotaAge, "à l’instant");
  assert.equal(snap.suggestion.fromLabel, "Par défaut");
  assert.equal(snap.suggestion.resetText, "maintenant");
  assert.equal(snap.suggestion.resetsNow, true);
  assert.equal(snap.routing.title, "Explicite uniquement");
  assert.equal(snap.magpie.orphans[0].note, "Preset disparu dans Magpie · dossier conservé");

  const workCard = snap.cards.find((c) => c.id === "work");
  assert.equal(workCard.identitySubtitle, "Profil isolé prêt");
  assert.equal(workCard.actions.signIn.label, "Se connecter…");

  const linkCard = snap.cards.find((c) => c.id === "magpie-a");
  assert.equal(linkCard.mapping[0].tier, "Principal");
  assert.equal(linkCard.gateway.label, "Passerelle inactive");
  assert.equal(linkCard.quota.note, "Solde non disponible");

  pointerBroken = true;
  await h.session.refreshStatus();
  const brokenSnap = h.session.getSnapshot(fr);
  assert.equal(brokenSnap.routing.title, "Pointeur actif non résolu");
  assert.equal(brokenSnap.brokenPointer.recovery.label, "Utiliser Défaut");

  h.session.startSignIn("work");
  h.session.startSetEndpointKey("ep1");
  assert.equal(localeReads, 2, "sign-in and set-key launch actions consult getLocale()");
  assert.equal(h.runCalls.length, 2);
});

test("contract and magpie-link emit message descriptors while keeping raw CLI errors and invariants verbatim", () => {
  const customCatalogs = {
    en: LOCALE_CATALOGS.en,
    fr: {
      "profile.nameEmpty": "Entrez un nom de profil.",
      "profile.nameInvalid": "Utilisez 1 à 64 lettres, chiffres, tirets ou traits bas.",
      "profile.nameReserved": "Le nom de profil « {name} » est réservé.",
      "error.cliCommandFailed": "La commande herdr-accounts a échoué",
      "error.noResult": "{title} : aucun résultat",
      "error.cliMissing": "herdr-accounts n’est pas installé sur cette Machine.",
      "error.timedOut": "herdr-accounts a expiré avant de terminer.",
      "error.unreachable": "La Machine est actuellement hors ligne ou injoignable.",
      "error.withExitCode": "{title} (code {code})",
      "error.title.status": "Échec du statut",
      "error.title.quota": "Échec de la sonde de quota",
      "error.title.create": "Échec de la création du profil",
      "error.title.sync": "Échec de la synchronisation",
      "error.title.use": "Échec du changement de compte",
      "error.title.remove": "Échec de la suppression du profil",
      "error.title.shim": "Échec de la mise à jour du shim PATH",
      "error.title.endpoint": "Échec de l’enregistrement du point d’accès",
      "error.title.hook": "Échec de la mise à jour du hook shell",
      "error.title.nativeRestore": "Échec de la restauration des paramètres natifs",
      "error.title.linkPrefs": "Échec de la modification du lien",
      "error.title.linkModels": "Échec de la liste des modèles de passerelle",
    },
  };
  const en = (v) => localizeMessage("en", v, customCatalogs);
  const fr = (v) => localizeMessage("fr", v, customCatalogs);

  const emptyName = validateProfileName("");
  assert.equal(typeof emptyName.message, "object");
  assert.equal(en(emptyName.message), "Enter a profile name.");
  assert.equal(fr(emptyName.message), "Entrez un nom de profil.");

  const badName = validateProfileName("-bad");
  assert.equal(en(badName.message), "Use 1–64 letters, digits, hyphens, or underscores, starting with a letter or digit.");
  assert.equal(fr(badName.message), "Utilisez 1 à 64 lettres, chiffres, tirets ou traits bas.");

  const reservedName = validateProfileName("default");
  assert.equal(en(reservedName.message), 'Profile name "default" is reserved.');
  assert.equal(fr(reservedName.message), "Le nom de profil « default » est réservé.");

  // Raw CLI envelope error.message passes through verbatim; empty message falls back to descriptor.
  const rawEnv = parseErrorEnvelope({ code: 2, stdout: JSON.stringify({ error: { code: "bad", message: "raw cli failure" } }), stderr: "" });
  assert.equal(rawEnv.message, "raw cli failure");
  assert.equal(fr(rawEnv.message), "raw cli failure");

  const emptyEnv = parseErrorEnvelope({ code: 1, stdout: JSON.stringify({ error: { code: "bad", message: "" } }), stderr: "" });
  assert.equal(typeof emptyEnv.message, "object");
  assert.equal(en(emptyEnv.message), "herdr-accounts command failed");
  assert.equal(fr(emptyEnv.message), "La commande herdr-accounts a échoué");

  // Transport failures accept either a msg() title or a plain string title.
  assert.equal(fr(classifyTransportFailure(null, msg("error.title.status")).error.message), "Échec du statut : aucun résultat");
  assert.equal(fr(classifyTransportFailure(null, "CustomOp").error.message), "CustomOp : aucun résultat");
  assert.equal(en(classifyTransportFailure({ missing: true }).error.message), "herdr-accounts is not installed on this Machine.");
  assert.equal(fr(classifyTransportFailure({ missing: true }).error.message), "herdr-accounts n’est pas installé sur cette Machine.");
  assert.equal(fr(classifyTransportFailure({ timedOut: true }).error.message), "herdr-accounts a expiré avant de terminer.");
  assert.equal(fr(classifyTransportFailure({ unreachable: true }).error.message), "La Machine est actuellement hors ligne ou injoignable.");

  // Raw CLI stderr passes verbatim in fallbackCliError; missing stderr emits nested descriptor.
  const rawStderr = fallbackCliError({ code: 2, stdout: "", stderr: "raw stderr line" }, msg("error.title.sync"));
  assert.equal(rawStderr.message, "raw stderr line");
  assert.equal(fr(rawStderr.message), "raw stderr line");

  const exitFallback = fallbackCliError({ code: 7, stdout: "", stderr: "" }, msg("error.title.sync"));
  assert.equal(en(exitFallback.message), "Sync failed (exit 7)");
  assert.equal(fr(exitFallback.message), "Échec de la synchronisation (code 7)");

  // All 12 outcome parsers emit localized descriptors for empty failure & null outcome.
  const parsers = [
    [parseStatusOutcome, "Status failed", "Échec du statut"],
    [parseQuotaOutcome, "Quota probe failed", "Échec de la sonde de quota"],
    [parseCreateOutcome, "Create profile failed", "Échec de la création du profil"],
    [parseSyncOutcome, "Sync failed", "Échec de la synchronisation"],
    [parseUseOutcome, "Switch account failed", "Échec du changement de compte"],
    [parseRemoveOutcome, "Remove profile failed", "Échec de la suppression du profil"],
    [parseShimOutcome, "PATH shim update failed", "Échec de la mise à jour du shim PATH"],
    [parseEndpointOutcome, "Saving the endpoint failed", "Échec de l’enregistrement du point d’accès"],
    [parseHookOutcome, "Shell Hook update failed", "Échec de la mise à jour du hook shell"],
    [parseNativeRestoreOutcome, "Restoring native settings failed", "Échec de la restauration des paramètres natifs"],
    [parseLinkPrefsOutcome, "Link change failed", "Échec de la modification du lien"],
    [parseLinkModelsOutcome, "Listing gateway models failed", "Échec de la liste des modèles de passerelle"],
  ];
  for (const [parse, enTitle, frTitle] of parsers) {
    assert.equal(en(parse(null).error.message), `${enTitle}: no result`);
    assert.equal(fr(parse(null).error.message), `${frTitle} : aucun résultat`);
    assert.equal(en(parse({ code: 3, stdout: "", stderr: "" }).error.message), `${enTitle} (exit 3)`);
    assert.equal(fr(parse({ code: 3, stdout: "", stderr: "" }).error.message), `${frTitle} (code 3)`);
    assert.equal(fr(parse({ code: 1, stdout: "", stderr: "raw cli stderr" }).error.message), "raw cli stderr");
  }

  // Internal invariants stay plain English Error strings.
  assert.throws(() => routingShimArgs("bogus"), /Unsupported shim action: bogus/);
  assert.throws(() => routingHookArgs("bogus"), /Unsupported hook action: bogus/);
});

test("endpoint validateEndpointDraft emits message descriptors for every validation rule", () => {
  const customCatalogs = {
    en: LOCALE_CATALOGS.en,
    fr: {
      "endpoint.validation.idEmpty": "Entrez un identifiant de compte.",
      "endpoint.validation.idInvalid": "Identifiant invalide.",
      "endpoint.validation.idReserved": "« {id} » est réservé.",
      "endpoint.validation.idDuplicate": "Un compte nommé « {id} » existe déjà.",
      "endpoint.validation.displayNameTooLong": "Nom trop long (max 64).",
      "endpoint.validation.baseUrlEmpty": "Entrez l’URL de base.",
      "endpoint.validation.baseUrlInvalid": "URL http(s) invalide.",
      "endpoint.validation.baseUrlCredentials": "Retirez les identifiants de l’URL.",
      "endpoint.validation.baseUrlInsecureHttp": "Utilisez https (http uniquement en local).",
      "endpoint.validation.modelSpaces": "Pas d’espaces dans les modèles.",
      "endpoint.validation.keyEnvEmpty": "Nommez la variable d’environnement.",
      "endpoint.validation.keyEnvInvalid": "Nom de variable invalide.",
    },
  };
  const en = (v) => localizeMessage("en", v, customCatalogs);
  const fr = (v) => localizeMessage("fr", v, customCatalogs);
  const check = (patch, opts) => validateEndpointDraft({ ...emptyEndpointDraft(), ...patch }, opts).errors;

  const e1 = check({ id: "", baseUrl: "" });
  assert.equal(typeof e1.id, "object");
  assert.equal(en(e1.id), "Enter an Account id.");
  assert.equal(fr(e1.id), "Entrez un identifiant de compte.");
  assert.equal(en(e1.baseUrl), "Enter the endpoint base URL.");
  assert.equal(fr(e1.baseUrl), "Entrez l’URL de base.");

  assert.equal(fr(check({ id: "-bad", baseUrl: "ftp://x", displayName: "x".repeat(65) }).id), "Identifiant invalide.");
  assert.equal(fr(check({ id: "-bad", baseUrl: "ftp://x", displayName: "x".repeat(65) }).displayName), "Nom trop long (max 64).");
  assert.equal(fr(check({ id: "-bad", baseUrl: "ftp://x", displayName: "x".repeat(65) }).baseUrl), "URL http(s) invalide.");

  assert.equal(en(check({ id: "default", baseUrl: "https://a@b.example" }).id), '"default" is reserved.');
  assert.equal(fr(check({ id: "default", baseUrl: "https://a@b.example" }).id), "« default » est réservé.");
  assert.equal(fr(check({ id: "default", baseUrl: "https://a@b.example" }).baseUrl), "Retirez les identifiants de l’URL.");

  assert.equal(en(check({ id: "relay", baseUrl: "http://relay.example" }, { existingIds: ["relay"] }).id), 'An Account named "relay" already exists.');
  assert.equal(fr(check({ id: "relay", baseUrl: "http://relay.example" }, { existingIds: ["relay"] }).id), "Un compte nommé « relay » existe déjà.");
  assert.equal(fr(check({ id: "relay", baseUrl: "http://relay.example" }, { existingIds: ["relay"] }).baseUrl), "Utilisez https (http uniquement en local).");

  const d = { ...emptyEndpointDraft(), id: "relay", baseUrl: "https://relay.example", keySource: "env", keyEnv: "" };
  d.models.main = "has space";
  const e2 = validateEndpointDraft(d).errors;
  assert.equal(fr(e2["model.main"]), "Pas d’espaces dans les modèles.");
  assert.equal(fr(e2.keyEnv), "Nommez la variable d’environnement.");
  assert.equal(fr(check({ id: "relay", baseUrl: "https://relay.example", keySource: "env", keyEnv: "1BAD" }).keyEnv), "Nom de variable invalide.");
});

test("endpoint, sign-in, link, and native actions emit localized notice descriptors (including nested tier labels)", async () => {
  const customCatalogs = {
    en: LOCALE_CATALOGS.en,
    fr: {
      "tier.opus.label": "Opus (FR)",
      "tier.sonnet.label": "Sonnet (FR)",
      "notice.endpointCreated": "Point d’accès {account} créé.",
      "notice.endpointSaved": "Point d’accès {account} enregistré.",
      "notice.setKeyReplace": "Saisissez la nouvelle clé pour {account} dans le terminal.",
      "notice.setKeyStored": "Clé enregistrée pour {account}.",
      "notice.setKeyTimeout": "Attente de la clé de {account} expirée.",
      "notice.signedIn": "Connecté à {account}.",
      "notice.signInTimeout": "Connexion pour {account} expirée.",
      "notice.linkHidden": "{name} masqué.",
      "notice.linkShown": "{name} réaffiché.",
      "notice.linkOverrideSet": "{tier} sur {name} utilise maintenant {model}.",
      "notice.linkTierReset": "{tier} sur {name} suit de nouveau le Preset.",
      "notice.linkAllReset": "{name} suit de nouveau son Preset.",
      "notice.nativeRestored": "Paramètres natifs restaurés.",
      "notice.nativeRestoredPartial": "Magpie restauré, mais d’autres clés de routage restent.",
    },
  };
  const en = (v) => localizeMessage("en", v, customCatalogs);
  const fr = (v) => localizeMessage("fr", v, customCatalogs);

  // API Endpoint save/edit + Set-key Terminal & Sign-in Terminal through Panel Session seam
  let storedKey = false;
  let loggedIn = false;
  let epCreated = true;
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-endpoints");
        const pending = doc.harnesses.claude.accounts.find((a) => a.id === "pending");
        pending.id = "ep1";
        pending.endpoint.keyState = storedKey ? "stored" : "missing";
        pending.status = storedKey ? "ready" : "needs_key";
        doc.harnesses.claude.accounts.push({
          id: "work",
          kind: "oauth-profile",
          loggedIn,
          status: loggedIn ? "ready" : "needs_auth",
          active: false,
          liveSessions: [],
          capabilities: { canRemove: true, canSync: true, canSignIn: true, canLaunchTab: true },
        });
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      if (args[0] === "endpoint") {
        return okJson({
          schemaVersion: 1,
          harness: "claude",
          account: "ep1",
          created: epCreated,
          endpoint: {
            displayName: "ep1",
            baseUrl: "https://ep.example",
            models: {},
            effort: "",
            auth: "bearer",
            keySource: "env",
            keyEnv: "EP_KEY",
            keyState: "env",
          },
        });
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session } = h;
  await session.start();

  await session.saveEndpoint("create", { ...emptyEndpointDraft(), id: "ep2", baseUrl: "https://ep.example", keySource: "env", keyEnv: "EP_KEY" });
  assert.equal(typeof session.getSnapshot().notice.text, "object");
  assert.equal(en(session.getSnapshot().notice.text), "Created endpoint ep1.");
  assert.equal(fr(session.getSnapshot().notice.text), "Point d’accès ep1 créé.");

  epCreated = false;
  await session.saveEndpoint(
    "edit",
    { ...emptyEndpointDraft(), id: "ep1", baseUrl: "https://ep2.example", keySource: "env", keyEnv: "EP_KEY" },
    { ...emptyEndpointDraft(), id: "ep1", baseUrl: "https://ep.example", keySource: "env", keyEnv: "EP_KEY" },
  );
  assert.equal(en(session.getSnapshot().notice.text), "Saved endpoint ep1.");
  assert.equal(fr(session.getSnapshot().notice.text), "Point d’accès ep1 enregistré.");

  // Start watching for missing key -> stored
  session.startSetEndpointKey("ep1");
  storedKey = true;
  h.advance(4_000);
  await session.tick();
  assert.equal(en(session.getSnapshot().notice.text), "Stored the key for ep1.");
  assert.equal(fr(session.getSnapshot().notice.text), "Clé enregistrée pour ep1.");

  // Replace existing key
  session.startSetEndpointKey("ep1");
  assert.equal(en(session.getSnapshot().notice.text), "Enter the new key for ep1 in the Set key terminal.");
  assert.equal(fr(session.getSnapshot().notice.text), "Saisissez la nouvelle clé pour ep1 dans le terminal.");

  // Set-key timeout
  storedKey = false;
  await session.refreshStatus();
  session.startSetEndpointKey("ep1");
  h.advance(TERMINAL_TIMEOUT_MS);
  await session.tick();
  assert.equal(en(session.getSnapshot().notice.text), "Stopped waiting for the key of ep1. Refresh after storing it.");
  assert.equal(fr(session.getSnapshot().notice.text), "Attente de la clé de ep1 expirée.");

  // Sign-in Terminal completion & timeout
  session.startSignIn("work");
  loggedIn = true;
  h.advance(4_000);
  await session.tick();
  assert.equal(en(session.getSnapshot().notice.text), "Signed in to work.");
  assert.equal(fr(session.getSnapshot().notice.text), "Connecté à work.");

  loggedIn = false;
  await session.refreshStatus();
  session.startSignIn("work");
  h.advance(TERMINAL_TIMEOUT_MS);
  await session.tick();
  assert.equal(en(session.getSnapshot().notice.text), "Sign-in watcher for work timed out. Refresh after completing sign-in.");
  assert.equal(fr(session.getSnapshot().notice.text), "Connexion pour work expirée.");
  session.close();

  // Magpie Link actions (with nested tierLabelMsg) & Native Settings Override restore through Panel Session seam
  let partial = false;
  const linkHarness = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") return okJson(fixtureJson("status-magpie-links"));
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      if (args[0] === "link") {
        return okJson({ schemaVersion: 1, harness: "claude", account: "magpie-a", preset: "Alpha", hidden: args[1] === "hide", overrides: {} });
      }
      if (args[0] === "native" && args[1] === "restore") {
        return okJson({
          schemaVersion: 1,
          restoredBy: "magpie",
          nativeOverride: partial ? { settingsFile: "/Users/dev/.claude/settings.json", keys: ["k"], restore: "magpie" } : null,
        });
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  await linkHarness.session.start();

  const linkNotices = [];
  await linkHarness.session.hideLink("magpie-a");
  linkNotices.push(linkHarness.session.getSnapshot().notice);
  await linkHarness.session.unhideLink("magpie-a");
  linkNotices.push(linkHarness.session.getSnapshot().notice);
  await linkHarness.session.setLinkOverride("magpie-a", "opus", "acme/m1");
  linkNotices.push(linkHarness.session.getSnapshot().notice);
  await linkHarness.session.clearLinkOverride("magpie-a", "sonnet");
  linkNotices.push(linkHarness.session.getSnapshot().notice);
  await linkHarness.session.clearLinkOverride("magpie-a", null);
  linkNotices.push(linkHarness.session.getSnapshot().notice);

  assert.deepEqual(linkNotices.map((n) => en(n.text)), [
    "Hid Alpha.",
    "Alpha is shown again.",
    "Opus on Alpha now uses acme/m1.",
    "Sonnet on Alpha follows the Preset again.",
    "Alpha follows its Preset again.",
  ]);
  assert.deepEqual(linkNotices.map((n) => fr(n.text)), [
    "Alpha masqué.",
    "Alpha réaffiché.",
    "Opus (FR) sur Alpha utilise maintenant acme/m1.",
    "Sonnet (FR) sur Alpha suit de nouveau le Preset.",
    "Alpha suit de nouveau son Preset.",
  ]);

  await linkHarness.session.restoreNativeSettings();
  const n1 = linkHarness.session.getSnapshot().notice;
  partial = true;
  await linkHarness.session.restoreNativeSettings();
  const n2 = linkHarness.session.getSnapshot().notice;
  assert.equal(en(n1.text), "Restored the native settings. New Default sessions use its subscription.");
  assert.equal(fr(n1.text), "Paramètres natifs restaurés.");
  assert.equal(en(n2.text), "Magpie restored its settings, but other routing keys remain in the native settings.");
  assert.equal(fr(n2.text), "Magpie restauré, mais d’autres clés de routage restent.");
  linkHarness.session.close();
});

test("routing emits descriptors for inactive reasons and status messages while keeping raw CLI hint verbatim", async () => {
  const customCatalogs = {
    en: LOCALE_CATALOGS.en,
    fr: {
      "hook.inactive.notProbed": "Impossible de démarrer un nouveau shell.",
      "hook.inactive.alias": "Un alias claude prime sur le hook.",
      "hook.inactive.function": "Une autre fonction claude remplace le hook.",
      "hook.inactive.notLoaded": "Un nouveau shell de connexion ne charge pas {file}.",
      "hook.startupFile": "le fichier de démarrage",
      "hook.message.manual": "Un hook claude est défini manuellement dans {file} ; rien n’a été écrit.",
      "hook.message.added": "Ajouté à {file}. Prend effet dans les nouveaux shells.",
      "hook.message.removed": "Supprimé de {file}. Les shells ouverts le gardent jusqu’à leur fermeture.",
    },
  };
  const en = (v) => localizeMessage("en", v, customCatalogs);
  const fr = (v) => localizeMessage("fr", v, customCatalogs);

  assert.equal(hookInactiveReason("absent", "/Users/dev/.zshrc", { shellProbed: true }), null);
  assert.equal(en(hookInactiveReason("installed", "/Users/dev/.zshrc", { shellProbed: false })), "Could not start a new shell to confirm the hook loads.");
  assert.equal(fr(hookInactiveReason("installed", "/Users/dev/.zshrc", { shellProbed: false })), "Impossible de démarrer un nouveau shell.");
  assert.equal(fr(hookInactiveReason("installed", "/Users/dev/.zshrc", { shellProbed: true, claudeCommandType: "alias" })), "Un alias claude prime sur le hook.");
  assert.equal(fr(hookInactiveReason("installed", "/Users/dev/.zshrc", { shellProbed: true, claudeCommandType: "function" })), "Une autre fonction claude remplace le hook.");

  // Nested hook.startupFile fallback when file is empty
  const noFile = hookInactiveReason("installed", "", { shellProbed: true, claudeCommandType: "file" });
  assert.equal(en(noFile), "A new login shell does not load the startup file.");
  assert.equal(fr(noFile), "Un nouveau shell de connexion ne charge pas le fichier de démarrage.");

  const withFile = hookInactiveReason("installed", "/Users/dev/.zshrc", { shellProbed: true, claudeCommandType: "file" });
  assert.equal(en(withFile), "A new login shell does not load /Users/dev/.zshrc.");
  assert.equal(fr(withFile), "Un nouveau shell de connexion ne charge pas /Users/dev/.zshrc.");

  // Raw CLI hint passes through verbatim
  const rawHint = "~/.bash_profile does not source ~/.bashrc";
  assert.equal(hookInactiveReason("installed", "/Users/dev/.bashrc", { shellProbed: true, claudeCommandType: "file" }, rawHint), rawHint);
  assert.equal(fr(hookInactiveReason("installed", "/Users/dev/.bashrc", { shellProbed: true, claudeCommandType: "file" }, rawHint)), rawHint);

  // Shell Hook install/uninstall/manual messages through Panel Session seam
  let hookMode = "absent";
  const routingHarness = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-single-default");
        doc.harnesses.claude.routing = { ...doc.harnesses.claude.routing, shell: "zsh", shellHookActive: true, shellProbed: true };
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      if (args[0] === "routing" && args[1] === "hook") {
        if (hookMode === "manual") {
          return okJson({ schemaVersion: 1, state: "manual", shell: "zsh", file: "/Users/dev/.zshrc", manualFile: "/Users/dev/.zprofile" });
        }
        if (args[2] === "install") {
          hookMode = "installed";
          return okJson({ schemaVersion: 1, state: "installed", shell: "zsh", file: "/Users/dev/.zshrc", hint: "" });
        }
        if (args[2] === "uninstall") {
          hookMode = "absent";
          return okJson({ schemaVersion: 1, state: "absent", shell: "zsh", file: "/Users/dev/.zshrc", hint: "" });
        }
        return okJson({ schemaVersion: 1, state: hookMode, shell: "zsh", file: "/Users/dev/.zshrc", hint: "" });
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  await routingHarness.session.start();
  await routingHarness.session.selectTab("routing");

  await routingHarness.session.enableShellHook();
  let snap = routingHarness.session.getSnapshot().shellHook;
  assert.equal(typeof snap.message.text, "object");
  assert.equal(en(snap.message.text), "Added to /Users/dev/.zshrc. Takes effect in new shells.");
  assert.equal(fr(snap.message.text), "Ajouté à /Users/dev/.zshrc. Prend effet dans les nouveaux shells.");

  await routingHarness.session.disableShellHook();
  snap = routingHarness.session.getSnapshot().shellHook;
  assert.equal(en(snap.message.text), "Removed from /Users/dev/.zshrc. Open shells keep it until they exit.");
  assert.equal(fr(snap.message.text), "Supprimé de /Users/dev/.zshrc. Les shells ouverts le gardent jusqu’à leur fermeture.");

  hookMode = "manual";
  await routingHarness.session.enableShellHook();
  snap = routingHarness.session.getSnapshot().shellHook;
  assert.equal(en(snap.message.text), "A claude hook is set by hand in /Users/dev/.zprofile; nothing was written.");
  assert.equal(fr(snap.message.text), "Un hook claude est défini manuellement dans /Users/dev/.zprofile ; rien n’a été écrit.");
  routingHarness.session.close();
});

test("sync-notice emits nested message descriptors for empty, single, multi, and conflict syncs", () => {
  const customCatalogs = {
    en: LOCALE_CATALOGS.en,
    fr: {
      "sync.noProfiles": "Aucun profil géré à synchroniser.",
      "sync.syncedOne": "{account} synchronisé",
      "sync.syncedMany": "{count} profils synchronisés",
      "sync.note.deferred": "{file} différé (session active sur {accounts})",
      "sync.note.overwritten": "écrasé : {items}",
      "sync.note.unshared": "non partagé : {items}",
      "sync.withNotes": "{summary} · {notes}",
    },
  };
  const en = (v) => localizeMessage("en", v, customCatalogs);
  const fr = (v) => localizeMessage("fr", v, customCatalogs);

  const empty = formatSyncNotice([]);
  assert.equal(empty.level, "info");
  assert.equal(typeof empty.text, "object");
  assert.equal(en(empty.text), "No Managed Profiles to sync.");
  assert.equal(fr(empty.text), "Aucun profil géré à synchroniser.");

  const oneOk = formatSyncNotice([{ account: "work", unshared: [], overwritten: [], deferred: "" }]);
  assert.equal(oneOk.level, "success");
  assert.equal(en(oneOk.text), "Synced work");
  assert.equal(fr(oneOk.text), "work synchronisé");

  const manyOk = formatSyncNotice([
    { account: "work", unshared: [], overwritten: [], deferred: "" },
    { account: "team", unshared: [], overwritten: [], deferred: "" },
  ]);
  assert.equal(manyOk.level, "success");
  assert.equal(en(manyOk.text), "Synced 2 profiles");
  assert.equal(fr(manyOk.text), "2 profils synchronisés");

  const withNotes = formatSyncNotice([
    { account: "acc2", unshared: ["b", "a"], overwritten: ["outputStyle"], deferred: "live_session" },
    { account: "acc3", unshared: ["a"], overwritten: [], deferred: "" },
  ]);
  assert.equal(withNotes.level, "warning");
  assert.equal(en(withNotes.text), "Synced 2 profiles · .claude.json deferred (live session on acc2); overwritten: acc2:outputStyle; unshared: a, b");
  assert.equal(fr(withNotes.text), "2 profils synchronisés · .claude.json différé (session active sur acc2); écrasé : acc2:outputStyle; non partagé : a, b");

  const agyDeferred = formatSyncNotice(
    [{ account: "acc2", unshared: [], overwritten: [], deferred: "live_session" }],
    { harness: "antigravity" },
  );
  assert.equal(agyDeferred.level, "warning");
  assert.equal(en(agyDeferred.text), "Synced acc2 · settings.json deferred (live session on acc2)");
  assert.equal(fr(agyDeferred.text), "acc2 synchronisé · settings.json différé (session active sur acc2)");
});

test("controller model mutations and remove guards emit localized notice and error descriptors", async () => {
  const customCatalogs = {
    en: LOCALE_CATALOGS.en,
    fr: {
      "notice.profileCreated": "Profil {account} créé.",
      "notice.activeAccountSet": "Compte actif défini sur {account}.",
      "notice.profileRemoved": "Profil {account} supprimé.",
      "notice.shimInstalled": "Shim PATH installé dans {path}.",
      "notice.shimInstalledShadowed": "Shim PATH installé, mais un autre claude passe avant dans PATH.",
      "notice.shimRemoved": "Shim PATH supprimé.",
      "remove.notArmed": "Cliquez encore sur Supprimer pour confirmer.",
      "remove.expired": "Confirmation expirée.",
      "remove.inUse": "Impossible de supprimer tant qu’une session est active.",
    },
  };
  const en = (v) => localizeMessage("en", v, customCatalogs);
  const fr = (v) => localizeMessage("fr", v, customCatalogs);

  let liveSessions = [];
  let precedesInPath = true;
  const statusDoc = () => ({
    schemaVersion: 1,
    cliVersion: "0.1.0",
    platform: "macos",
    harnesses: {
      claude: {
        id: "claude",
        displayName: "Claude Code",
        installed: true,
        activeAccount: "default",
        activePointer: { state: "ok", value: "default", detail: "" },
        routing: { mode: "explicit-only", healthy: true },
        accounts: [
          {
            id: "work",
            kind: "oauth-profile",
            label: "work",
            isDefault: false,
            status: "ready",
            loggedIn: true,
            capabilities: { canSetDefault: true, canLaunchTab: true, canSignIn: true, canSync: true, canRemove: true, canProbeQuota: true },
            liveSessions,
          },
        ],
      },
    },
  });

  const h = createPanelSessionHarness({
    now: 1_733_800_000_000,
    spaces: [{ id: "s1", name: "app", folder: "/Users/dev/app", machine: null, active: true }],
    focused: { space: "s1" },
    exec: async (_cmd, args) => {
      if (args[0] === "status") return okJson(statusDoc());
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      if (args[0] === "create") return okJson({ schemaVersion: 1, harness: "claude", account: args[3] });
      if (args[0] === "use") return okJson({ schemaVersion: 1, harness: "claude", activeAccount: args[3] });
      if (args[0] === "remove") return okJson({ schemaVersion: 1, harness: "claude", removed: args[3] });
      if (args[0] === "routing" && args[1] === "shim") {
        if (args[2] === "install") {
          return okJson({ schemaVersion: 1, action: "install", installed: true, precedesInPath, shimPath: "/Users/dev/.local/bin/claude" });
        }
        return okJson({ schemaVersion: 1, action: "uninstall", removed: true });
      }
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  await h.session.start();

  await h.session.createProfile("team");
  assert.equal(typeof h.session.getSnapshot().notice.text, "object");
  assert.equal(en(h.session.getSnapshot().notice.text), "Created profile team.");
  assert.equal(fr(h.session.getSnapshot().notice.text), "Profil team créé.");

  await h.session.useAccount("work");
  assert.equal(en(h.session.getSnapshot().notice.text), "Active Account set to work.");
  assert.equal(fr(h.session.getSnapshot().notice.text), "Compte actif défini sur work.");

  const notArmed = await h.session.confirmRemove("work");
  assert.equal(en(notArmed.error.message), "Click Remove again to confirm.");
  assert.equal(fr(notArmed.error.message), "Cliquez encore sur Supprimer pour confirmer.");

  h.session.armRemove("work");
  h.advance(5_000);
  const expired = await h.session.confirmRemove("work");
  assert.equal(en(expired.error.message), "Confirmation expired.");
  assert.equal(fr(expired.error.message), "Confirmation expirée.");

  h.session.armRemove("work");
  liveSessions = [{ pid: 101, sessionId: "s", cwd: "/tmp" }];
  await h.session.refreshStatus();
  const inUse = await h.session.confirmRemove("work");
  assert.equal(en(inUse.error.message), "Cannot remove while Live Sessions exist.");
  assert.equal(fr(inUse.error.message), "Impossible de supprimer tant qu’une session est active.");

  liveSessions = [];
  await h.session.refreshStatus();
  h.session.armRemove("work");
  await h.session.confirmRemove("work");
  assert.equal(en(h.session.getSnapshot().notice.text), "Removed profile work.");
  assert.equal(fr(h.session.getSnapshot().notice.text), "Profil work supprimé.");

  await h.session.installShim();
  assert.equal(h.session.getSnapshot().notice.level, "success");
  assert.equal(en(h.session.getSnapshot().notice.text), "Installed PATH Shim at /Users/dev/.local/bin/claude.");
  assert.equal(fr(h.session.getSnapshot().notice.text), "Shim PATH installé dans /Users/dev/.local/bin/claude.");

  precedesInPath = false;
  await h.session.installShim();
  assert.equal(h.session.getSnapshot().notice.level, "warning");
  assert.equal(en(h.session.getSnapshot().notice.text), "Installed PATH Shim, but another claude precedes it in PATH.");
  assert.equal(fr(h.session.getSnapshot().notice.text), "Shim PATH installé, mais un autre claude passe avant dans PATH.");

  await h.session.uninstallShim();
  assert.equal(en(h.session.getSnapshot().notice.text), "Removed PATH Shim.");
  assert.equal(fr(h.session.getSnapshot().notice.text), "Shim PATH supprimé.");
});

test("install-actions emits localized steps, errors, and all 4 installed/updated notice variants", async () => {
  const customCatalogs = {
    en: LOCALE_CATALOGS.en,
    fr: {
      "installer.step.starting": "Démarrage",
      "installer.step.checkingInstalled": "Vérification de herdr-accounts installé",
      "install.failed": "Échec de l’installation.",
      "install.postVerifyFailed": "herdr-accounts installé dans {path}, mais le panneau ne peut pas encore l’exécuter.",
      "notice.cliInstalled": "herdr-accounts installé.",
      "notice.cliInstalledVersion": "herdr-accounts {version} installé.",
      "notice.cliUpdated": "herdr-accounts mis à jour.",
      "notice.cliUpdatedVersion": "herdr-accounts {version} mis à jour.",
    },
  };
  const en = (v) => localizeMessage("en", v, customCatalogs);
  const fr = (v) => localizeMessage("fr", v, customCatalogs);

  let cliInstalled = false;
  let cliVersion = "";
  let nextInstalled = true;
  let nextVersion = "0.1.0";
  let installResult = { ok: true, executable: "/Users/dev/.local/bin/herdr-accounts", reported: "" };
  const steps = [];
  let capturePostVerifyStep = false;
  let h;
  h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") {
        if (capturePostVerifyStep) {
          steps.push(h.session.getSnapshot().install.step);
          capturePostVerifyStep = false;
        }
        if (!cliInstalled) throw new Error("cannot run program: ENOENT");
        const doc = fixtureJson("status-single-default");
        doc.cliVersion = cliVersion;
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
    installCli: async () => {
      steps.push(h.session.getSnapshot().install.step);
      if (installResult.ok) {
        cliInstalled = nextInstalled;
        cliVersion = nextVersion;
        capturePostVerifyStep = true;
      }
      return installResult;
    },
  });

  // 1. Installed with version
  await h.session.start();
  await h.session.installCli();
  assert.equal(typeof steps[0], "object");
  assert.equal(en(steps[0]), "Starting");
  assert.equal(fr(steps[0]), "Démarrage");
  assert.equal(en(steps[1]), "Checking the installed herdr-accounts");
  assert.equal(fr(steps[1]), "Vérification de herdr-accounts installé");
  assert.equal(en(h.session.getSnapshot().notice.text), "Installed herdr-accounts 0.1.0.");
  assert.equal(fr(h.session.getSnapshot().notice.text), "herdr-accounts 0.1.0 installé.");

  // 2. Installed without version
  cliInstalled = false;
  await h.session.refreshStatus();
  nextInstalled = true;
  nextVersion = "";
  installResult = { ok: true, executable: "/Users/dev/.local/bin/herdr-accounts", reported: "" };
  await h.session.installCli();
  assert.equal(en(h.session.getSnapshot().notice.text), "Installed herdr-accounts.");
  assert.equal(fr(h.session.getSnapshot().notice.text), "herdr-accounts installé.");

  // 3. Updated with version
  cliInstalled = true;
  cliVersion = "0.0.9";
  await h.session.refreshStatus();
  nextInstalled = true;
  nextVersion = "0.1.0";
  await h.session.installCli();
  assert.equal(en(h.session.getSnapshot().notice.text), "Updated herdr-accounts 0.1.0.");
  assert.equal(fr(h.session.getSnapshot().notice.text), "herdr-accounts 0.1.0 mis à jour.");

  // 4. Updated without version
  cliInstalled = true;
  cliVersion = "0.0.9";
  await h.session.refreshStatus();
  nextInstalled = true;
  nextVersion = "";
  await h.session.installCli();
  assert.equal(en(h.session.getSnapshot().notice.text), "Updated herdr-accounts.");
  assert.equal(fr(h.session.getSnapshot().notice.text), "herdr-accounts mis à jour.");

  // 5. Fallback install failure (empty error) and post-verify failure
  cliInstalled = false;
  await h.session.refreshStatus();
  installResult = { ok: false, error: "" };
  await h.session.installCli();
  assert.equal(en(h.session.getSnapshot().install.error), "Install failed.");
  assert.equal(fr(h.session.getSnapshot().install.error), "Échec de l’installation.");

  installResult = { ok: true, executable: "/custom/bin/herdr-accounts" };
  nextInstalled = false;
  await h.session.installCli();
  assert.equal(
    en(h.session.getSnapshot().install.error),
    "herdr-accounts was installed at /custom/bin/herdr-accounts, but the panel still cannot run it.",
  );
  assert.equal(
    fr(h.session.getSnapshot().install.error),
    "herdr-accounts installé dans /custom/bin/herdr-accounts, mais le panneau ne peut pas encore l’exécuter.",
  );
});

test("installer-posix and installer emit localized descriptors, keep raw shell errors verbatim, and dedupe note descriptors", async () => {
  const customCatalogs = {
    en: LOCALE_CATALOGS.en,
    fr: {
      "install.detectPlatformFailed": "Plateforme introuvable.",
      "install.unknownPlatform": "inconnue",
      "install.unsupportedPlatform": "Plateforme non prise en charge ({platform}).",
      "install.tempDirFailed": "Échec création dossier temp.",
      "install.sha256Missing": "sha256sum requis.",
      "install.deployLocalFailed": "Déploiement local impossible.",
      "install.finalizeRemoteFailed": "Le binaire envoyé ne s’est pas exécuté.",
      "install.windowsNeedsWsl": "Utilisez WSL sous Windows.",
      "install.noReleasePublished": "Aucune version publiée dans {repo} ({tag}).",
      "install.releaseDownloadFailed": "Échec téléchargement {newest} dans {repo}.",
      "install.releasesUnreadable": "Versions illisibles pour {repo}.",
      "install.sumsMissing": "SHA256SUMS absent.",
      "install.checksumMissing": "Somme absente pour {asset}.",
      "install.checksumMismatch": "Somme invalide pour {asset} ({expected} != {actual}).",
      "install.extractFailed": "Échec décompression {asset} : {detail}",
      "install.genericInstallError": "échec installation",
      "install.genericUploadError": "échec envoi",
      "install.acquireFailedLocal": "Acquisition impossible pour {platform}.",
      "install.acquireFailedLocalWithNotes": "Acquisition impossible pour {platform}. {notes}",
      "install.acquireFailedOn": "Acquisition impossible pour {platform} sur {host}.",
      "install.acquireFailedOnWithNotes": "Acquisition impossible pour {platform} sur {host}. {notes}",
      "install.uploadFailed": "Échec envoi vers {host} : {detail}",
      "install.verifyFailed": "Échec exécution sur {host} : {detail}",
      "install.note.goMissingLocal": "Go absent localement.",
      "install.note.goMissingOn": "Go absent sur {host}.",
      "install.note.localBuildFailed": "échec build local : {detail}",
      "install.note.remoteBuildFailed": "échec build sur {host} : {detail}",
      "install.note.reuseLocalBinaryFailed": "réutilisation binaire local impossible.",
      "install.note.localRepoBuildFailed": "échec build dépôt {repo}@{ref} : {detail}",
      "install.note.remoteRepoBuildFailed": "échec build dépôt {repo}@{ref} sur {host} : {detail}",
      "install.note.repoMissingPiece": "{repo}@{ref} ne contient pas account-manager/cli.",
      "install.note.ghFetchFailed": "échec gh pour {repo}.",
      "install.note.ghFetchFailedOn": "échec gh pour {repo} sur {host}.",
      "install.note.ghNotAuthenticated": "gh non connecté.",
      "install.note.ghNotAuthenticatedOn": "gh non connecté sur {host}.",
      "install.note.stagingFailedOn": "échec dossier temp sur {host}.",
      "install.note.localStagingFailed": "échec dossier temp local.",
      "install.note.hcMissing": "hc absent ici.",
      "install.note.hcMissingAirGapped": "hc absent pour relais.",
      "install.note.hcUploadFailed": "échec hc : {detail}",
      "installer.step.checkingLocalPlatform": "Vérification plateforme locale",
      "installer.step.checkingRemotePlatform": "Vérification plateforme de {host}",
      "installer.step.buildingFor": "Compilation pour {platform}",
      "installer.step.buildingOn": "Compilation sur {host} ({platform})",
      "installer.step.preparingLocalBinary": "Préparation binaire local",
      "installer.step.downloading": "Téléchargement {version}",
      "installer.step.downloadingOn": "Téléchargement {version} sur {host}",
      "installer.step.buildingFromRepo": "Compilation depuis {repo}@{ref}",
      "installer.step.buildingFromRepoOn": "Compilation depuis {repo}@{ref} sur {host}",
      "installer.step.installingBinary": "Installation dans ~/.local/bin",
      "installer.step.installingBinaryOn": "Installation dans ~/.local/bin sur {host}",
      "installer.step.uploadingTo": "Envoi vers {host}",
    },
  };
  const en = (v) => localizeMessage("en", v, customCatalogs);
  const fr = (v) => localizeMessage("fr", v, customCatalogs);

  // installer-posix.js fallbacks vs raw stderr
  const emptyErrExec = async () => ({ code: 1, stdout: "", stderr: "" });
  const emptySafeExec = async () => ({ ok: false, code: 1, stdout: "", stderr: "", error: "" });
  const rawErrExec = async () => ({ code: 1, stdout: "", stderr: "raw sh failure" });
  const emptyPosix = createPosixShell({ exec: emptyErrExec, safeExec: emptySafeExec });
  const rawPosix = createPosixShell({ exec: rawErrExec, safeExec });

  assert.equal(en((await emptyPosix.detectPlatform()).error), "Could not detect this Machine's platform.");
  assert.equal(fr((await emptyPosix.detectPlatform()).error), "Plateforme introuvable.");
  assert.equal(fr((await rawPosix.detectPlatform()).error), "raw sh failure");

  const emptyStdoutPosix = createPosixShell({ exec: async () => ({ code: 0, stdout: "", stderr: "" }), safeExec });
  assert.equal(en((await emptyStdoutPosix.detectPlatform()).error), "No herdr-accounts build for this platform (unknown); macOS and Linux on amd64/arm64 are supported.");
  assert.equal(fr((await emptyStdoutPosix.detectPlatform()).error), "Plateforme non prise en charge (inconnue).");

  assert.equal(fr((await emptyPosix.createTempDir()).error), "Échec création dossier temp.");
  assert.equal(fr((await emptyPosix.sha256("/x")).error), "sha256sum requis.");
  assert.equal(fr((await emptyPosix.deployLocalBinary({ tmpBin: "/a", stageName: "s" })).error), "Déploiement local impossible.");
  assert.equal(fr((await emptyPosix.finalizeRemoteBinary({ remoteStageRel: "s" })).error), "Le binaire envoyé ne s’est pas exécuté.");

  // installer.js: Windows WSL refusal and describeMissingRelease
  const winRes = await installOrUpgradeCli({ exec: emptyErrExec, platform: "windows" });
  assert.equal(typeof winRes.error, "object");
  assert.equal(en(winRes.error), "herdr-accounts runs on macOS and Linux. On Windows, install it inside WSL.");
  assert.equal(fr(winRes.error), "Utilisez WSL sous Windows.");

  assert.equal(fr(describeMissingRelease({ repo: "o/r", version: "0.1.0", listed: true, newest: "" })), "Aucune version publiée dans o/r (account-manager-v0.1.0).");
  assert.equal(fr(describeMissingRelease({ repo: "o/r", version: "0.1.0", listed: true, newest: "account-manager-v0.0.9" })), "Échec téléchargement account-manager-v0.0.9 dans o/r.");
  assert.equal(fr(describeMissingRelease({ repo: "o/r", version: "0.1.0", listed: false, newest: "" })), "Versions illisibles pour o/r.");

  // installer.js: note deduplication for duplicate goMissingNote on remote host!
  const makeShell = ({ machine = null, cliDir = "", tools = {} } = {}) => ({
    machine,
    defaultInstallCommand: "cmd",
    execOpts: () => ({}),
    joinPath: (...p) => p.join("/"),
    checkoutManualCommand: () => "cmd",
    detectPlatform: async () => ({ ok: true, target: { os: "linux", arch: "amd64" } }),
    createTempDir: async () => ({ ok: true, path: "/tmp/x" }),
    removeTempDir: async () => {},
    makeDir: async () => ({ ok: true }),
    findSourceCheckout: async () => cliDir,
    findTool: async (t) => tools[t] || "",
    buildGoBinary: async () => ({ ok: false, error: "raw go build stderr" }),
    copyLocalBinary: async () => ({ ok: false }),
    downloadFile: async () => ({ ok: false, error: "404" }),
    fetchText: async () => ({ ok: true, stdout: "[]", error: "" }),
    readText: async () => null,
    sha256: async () => ({ ok: true, hash: "a".repeat(64) }),
    extractBinary: async () => ({ ok: false, error: "raw tar stderr" }),
    fetchGhSourceArchive: async () => ({ ok: false, missingPiece: false }),
    deployLocalBinary: async () => ({ ok: false, error: "deploy failed" }),
    uploadToRemote: async () => ({ ok: false, error: "raw hc stderr" }),
    finalizeRemoteBinary: async () => ({ ok: false, error: "raw remote verify stderr" }),
  });

  const steps = [];
  const remoteNoGo = await installOrUpgradeCli({
    exec: emptyErrExec,
    machine: "vps",
    repoSlug: "o/r",
    onStep: (s) => steps.push(s),
    shells: {
      local: makeShell({ cliDir: "/src/account-manager/cli", tools: { hc: "/usr/bin/hc" } }),
      remote: makeShell({ machine: "vps" }),
    },
  });
  assert.equal(remoteNoGo.ok, false);
  const enErr = en(remoteNoGo.error);
  const frErr = fr(remoteNoGo.error);
  // Duplicate goMissingNote MUST collapse to a single occurrence!
  assert.equal(enErr.match(/Go is not installed on this Mac or PC\./g)?.length, 1, `expected deduplicated goMissingLocal in: ${enErr}`);
  assert.equal(frErr.match(/Go absent localement\./g)?.length, 1, `expected deduplicated French goMissingLocal in: ${frErr}`);
  assert.ok(steps.map(fr).includes("Vérification plateforme de vps"));
  assert.ok(steps.map(fr).includes("Téléchargement 0.1.0 sur vps"));

  // Raw build error stderr passes through verbatim inside localized note
  const localBuildFail = await installOrUpgradeCli({
    exec: emptyErrExec,
    repoSlug: "o/r",
    shells: {
      local: makeShell({ cliDir: "/src/account-manager/cli", tools: { go: "/usr/bin/go" } }),
    },
  });
  assert.match(en(localBuildFail.error), /Building from the source checkout failed: raw go build stderr/);
  assert.match(fr(localBuildFail.error), /échec build local : raw go build stderr/);

  // Release fatal errors: sumsMissing, checksumMissing, checksumMismatch, extractFailed
  const relDownloads = {
    "https://github.com/o/r/releases/download/account-manager-v0.1.0/SHA256SUMS": { ok: true },
    "https://github.com/o/r/releases/download/account-manager-v0.1.0/herdr-accounts-linux-amd64": { ok: true },
  };
  const sumsMissingRes = await installOrUpgradeCli({
    exec: emptyErrExec,
    repoSlug: "o/r",
    shells: { local: { ...makeShell(), downloadFile: async (u) => relDownloads[u] || { ok: false }, readText: async () => null } },
  });
  assert.equal(fr(sumsMissingRes.error), "SHA256SUMS absent.");

  const assetMissingRes = await installOrUpgradeCli({
    exec: emptyErrExec,
    repoSlug: "o/r",
    shells: { local: { ...makeShell(), downloadFile: async (u) => relDownloads[u] || { ok: false }, readText: async () => `${"a".repeat(64)}  other-asset\n` } },
  });
  assert.equal(fr(assetMissingRes.error), "Somme absente pour herdr-accounts-linux-amd64.");

  const mismatchRes = await installOrUpgradeCli({
    exec: emptyErrExec,
    repoSlug: "o/r",
    shells: { local: { ...makeShell(), downloadFile: async (u) => relDownloads[u] || { ok: false }, readText: async () => `${"b".repeat(64)}  herdr-accounts-linux-amd64\n` } },
  });
  assert.match(fr(mismatchRes.error), /^Somme invalide pour herdr-accounts-linux-amd64/);

  const extractFailRes = await installOrUpgradeCli({
    exec: emptyErrExec,
    repoSlug: "o/r",
    shells: { local: { ...makeShell(), downloadFile: async (u) => relDownloads[u] || { ok: false }, readText: async () => `${"a".repeat(64)}  herdr-accounts-linux-amd64\n` } },
  });
  assert.equal(fr(extractFailRes.error), "Échec décompression herdr-accounts-linux-amd64 : raw tar stderr");

  // Air-gapped remote upload failure + verify failure
  const authedGhExec = async (cmd, args) => (cmd === "/gh" && args[0] === "auth" ? { code: 0, stdout: "", stderr: "" } : { code: 1, stdout: "", stderr: "" });
  const uploadFailRes = await installOrUpgradeCli({
    exec: authedGhExec,
    machine: "vps",
    repoSlug: "o/r",
    shells: {
      local: {
        ...makeShell({ tools: { hc: "/hc", gh: "/gh", go: "/go" } }),
        fetchGhSourceArchive: async () => ({ ok: true, cliDir: "/tmp/src/account-manager/cli" }),
        buildGoBinary: async () => ({ ok: true }),
      },
      remote: makeShell({ machine: "vps" }),
    },
  });
  assert.equal(en(uploadFailRes.error), "Could not upload herdr-accounts to vps: raw hc stderr");
  assert.equal(fr(uploadFailRes.error), "Échec envoi vers vps : raw hc stderr");

  const verifyFailRes = await installOrUpgradeCli({
    exec: authedGhExec,
    machine: "vps",
    repoSlug: "o/r",
    shells: {
      local: {
        ...makeShell({ tools: { hc: "/hc", gh: "/gh", go: "/go" } }),
        fetchGhSourceArchive: async () => ({ ok: true, cliDir: "/tmp/src/account-manager/cli" }),
        buildGoBinary: async () => ({ ok: true }),
        uploadToRemote: async () => ({ ok: true }),
      },
      remote: makeShell({ machine: "vps" }),
    },
  });
  assert.equal(en(verifyFailRes.error), "herdr-accounts did not run on vps: raw remote verify stderr");
  assert.equal(fr(verifyFailRes.error), "Échec exécution sur vps : raw remote verify stderr");

  // Remote gh_source failure notes (not authenticated vs fetch failed vs repo build failed)
  const ghNotAuthedRemote = await installOrUpgradeCli({
    exec: emptyErrExec,
    machine: "vps",
    repoSlug: "o/r",
    shells: {
      local: makeShell({ tools: {} }),
      remote: makeShell({ machine: "vps", tools: { go: "/go" } }),
    },
  });
  assert.match(fr(ghNotAuthedRemote.error), /gh non connecté sur vps\./);
});

test("main.js and all 13 view files wire tr, avoid resetText === 'now', and stay <= 800 lines", () => {
  const mainSrc = readFileSync(`${MOD_DIR}main.js`, "utf8");
  assert.match(mainSrc, /readSharedLocale/);
  assert.match(mainSrc, /createTranslator/);
  assert.match(mainSrc, /getSnapshot\(tr\)/);
  assert.match(mainSrc, /formatFooterStatus\(snap,\s*tr\)/);
  assert.match(mainSrc, /getLocale:\s*\(\)\s*=>\s*readSharedLocale\(herdr\)/);

  const viewsDir = `${MOD_DIR}views/`;
  const viewFiles = readdirSync(viewsDir).filter((f) => f.endsWith(".js")).sort();
  assert.equal(viewFiles.length, 13, "expected all 13 view files");

  for (const file of ["main.js", ...viewFiles.map((f) => `views/${f}`)]) {
    const src = readFileSync(`${MOD_DIR}${file}`, "utf8");
    const lines = src.split("\n").length;
    assert.ok(lines <= 800, `${file} has ${lines} lines (cap 800)`);
    assert.doesNotMatch(src, /resetText\s*===?\s*["']now["']/, `${file} must use resetsNow instead of resetText === "now"`);
    if (file.startsWith("views/")) {
      assert.match(src, /\btr\b/, `${file} must accept/forward translator tr`);
    }
  }
});

test("views translate all UI strings via tr/tr.msg and apply narrow-panel (320px) layout fixes", async () => {
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "gpui-kit") return { shortCircuit: true, url: "virtual:am-i18n-gpui-kit" };
      if (specifier === "gpui-base") return { shortCircuit: true, url: "virtual:am-i18n-gpui-base" };
      if (specifier === "herdr") return { shortCircuit: true, url: "virtual:am-i18n-herdr" };
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === "virtual:am-i18n-gpui-kit") {
        return {
          shortCircuit: true,
          format: "module",
          source: `export class View {} export const div = () => globalThis.__amMakeEl("div");`,
        };
      }
      if (url === "virtual:am-i18n-gpui-base") {
        return {
          shortCircuit: true,
          format: "module",
          source: `
            const mk = (tag) => () => globalThis.__amMakeEl(tag);
            export const h_flex = mk("h_flex");
            export const v_flex = mk("v_flex");
            export const Input = { new: (s) => globalThis.__amMakeEl("Input", s) };
            export const Popup = { new: (id, trigger) => globalThis.__amMakeEl("Popup", { id, trigger }) };
            export const InputState = { new: (o) => o };
            export const ScrollHandle = { new: () => ({}) };
          `,
        };
      }
      if (url === "virtual:am-i18n-herdr") {
        return { shortCircuit: true, format: "module", source: "export {};" };
      }
      return nextLoad(url, context);
    },
  });

  const makeEl = (tag, initArg = null) => {
    const node = { tag, initArg, calls: {}, children: [] };
    const proxy = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "then") return undefined;
          if (prop === "__node") return node;
          return (...args) => {
            node.calls[prop] = node.calls[prop] || [];
            node.calls[prop].push(args);
            if (prop === "child") node.children.push(...args);
            if (prop === "children" && Array.isArray(args[0])) node.children.push(...args[0]);
            if (prop === "content") node.children.push(...args);
            if (prop === "when" && args[0] && typeof args[1] === "function") args[1](proxy);
            return proxy;
          };
        },
      },
    );
    return proxy;
  };
  globalThis.__amMakeEl = makeEl;
  after(() => {
    hook.deregister();
    delete globalThis.__amMakeEl;
  });

  const walkNodes = (root, out = []) => {
    if (!root) return out;
    if (Array.isArray(root)) {
      for (const item of root) walkNodes(item, out);
      return out;
    }
    if (typeof root === "object" && root.__node) {
      const n = root.__node;
      out.push(n);
      if (n.initArg?.trigger) walkNodes(n.initArg.trigger, out);
      for (const child of n.children) walkNodes(child, out);
    }
    return out;
  };
  const nodeTexts = (root) => {
    const texts = [];
    const visit = (item) => {
      if (item === null || item === undefined || item === false) return;
      if (typeof item === "string" || typeof item === "number") {
        texts.push(String(item));
        return;
      }
      if (Array.isArray(item)) {
        for (const x of item) visit(x);
        return;
      }
      if (typeof item === "object" && item.__node) {
        const n = item.__node;
        if (n.initArg?.trigger) visit(n.initArg.trigger);
        if (Array.isArray(n.calls.tooltip)) {
          for (const [tip] of n.calls.tooltip) if (typeof tip === "string") texts.push(tip);
        }
        for (const child of n.children) visit(child);
      }
    };
    visit(root);
    return texts;
  };
  const findById = (root, id) =>
    walkNodes(root).find((n) => n.calls.id?.[0]?.[0] === id || n.initArg?.id === id) ?? null;

  // Strict French test catalog where every EN key is prefixed with `FR:`.
  const frCatalog = Object.fromEntries(Object.entries(EN).map(([k, v]) => [k, `FR:${v}`]));
  const baseFr = createTranslator("fr", { catalogs: { en: EN, fr: frCatalog } });
  const tr = (key, params = null) => {
    assert.ok(key in EN, `view requested unknown i18n key: ${key}`);
    return baseFr(key, params);
  };
  tr.locale = "fr";
  tr.t = tr;
  tr.count = (baseKey, count, params = null) => {
    assert.ok(`${baseKey}.one` in EN && `${baseKey}.other` in EN, `view requested unknown plural key: ${baseKey}`);
    return baseFr.count(baseKey, count, params);
  };
  tr.msg = (value) => {
    if (value && typeof value === "object" && typeof value.key === "string") {
      assert.ok(value.key in EN, `view requested unknown msg key: ${value.key}`);
    }
    return baseFr.msg(value);
  };

  const t = {
    foreground: "#eee",
    muted: "#aaa",
    dim: "#777",
    accent: "#58f",
    accent_foreground: "#fff",
    solid: "#222",
    solid_foreground: "#fff",
    selected: "#333",
    surface: "#1a1a1a",
    raised: "#242424",
    hover: "#2d2d2d",
    popover: "#1f1f1f",
    border: "#333",
    input: "#444",
    ansi1: "#e55",
    ansi2: "#5c6",
    ansi3: "#eb5",
  };
  const noopActions = new Proxy({}, { get: () => () => {} });
  const fakeInputs = new Proxy({}, { get: () => ({ value: () => "", set_value: () => {} }) });

  const [
    headerMod,
    primitivesMod,
    installCardMod,
    accountsViewMod,
    endpointViewMod,
    linkEditorMod,
    linkQuotaMod,
    magpieLinkCardMod,
    magpieSectionMod,
    nativeOverrideMod,
    quotaBarsMod,
    routingViewMod,
    shellHookMod,
  ] = await Promise.all([
    import("../mods/account-manager/views/header.js"),
    import("../mods/account-manager/views/primitives.js"),
    import("../mods/account-manager/views/install-card.js"),
    import("../mods/account-manager/views/accounts-view.js"),
    import("../mods/account-manager/views/endpoint-view.js"),
    import("../mods/account-manager/views/link-override-editor.js"),
    import("../mods/account-manager/views/link-quota.js"),
    import("../mods/account-manager/views/magpie-link-card.js"),
    import("../mods/account-manager/views/magpie-section.js"),
    import("../mods/account-manager/views/native-override-block.js"),
    import("../mods/account-manager/views/quota-bars.js"),
    import("../mods/account-manager/views/routing-view.js"),
    import("../mods/account-manager/views/shell-hook-section.js"),
  ]);

  // 1. endpointFieldPlaceholder translates with custom translator and keeps baseUrl/RELAY_API_KEY verbatim.
  assert.equal(endpointViewMod.endpointFieldPlaceholder("id", tr), "FR:e.g. relay");
  assert.equal(endpointViewMod.endpointFieldPlaceholder("displayName", tr), "FR:optional, shown on the card");
  assert.equal(endpointViewMod.endpointFieldPlaceholder("baseUrl", tr), "https://gateway.example.com");
  assert.equal(endpointViewMod.endpointFieldPlaceholder("keyEnv", tr), "FR:e.g. RELAY_API_KEY");
  assert.equal(endpointViewMod.endpointFieldPlaceholder("model.opus", tr), "FR:model id for opus");

  // 2. header.js: translates tabs, Local fallback, tooltips, Sync/Refresh, and uses min_w(54).max_w(92).px(6)
  const hIdle = headerMod.renderHeader(
    t,
    { tab: "accounts", selectedMachine: null, machineOptions: [], busy: null, ui: { machineMenuOpen: false } },
    noopActions,
    tr,
  );
  const hIdleTexts = nodeTexts(hIdle);
  assert.ok(hIdleTexts.includes("FR:Accounts"));
  assert.ok(hIdleTexts.includes("FR:Routing"));
  assert.ok(hIdleTexts.includes("FR:Local"));
  assert.ok(hIdleTexts.includes("FR:Refresh"));
  const refreshNode = findById(hIdle, "am-refresh");
  assert.equal(refreshNode.calls.w, undefined, "#am-refresh must not use fixed w(54)");
  assert.deepEqual(refreshNode.calls.min_w?.[0], [54]);
  assert.deepEqual(refreshNode.calls.max_w?.[0], [92]);
  assert.deepEqual(refreshNode.calls.px?.[0], [6]);

  const hBusy = headerMod.renderHeader(
    t,
    {
      tab: "routing",
      selectedMachine: "vps",
      machineOptions: [{ key: "vps", machine: "vps", label: "vps", layout: "loading" }],
      busy: "sync",
      ui: { machineMenuOpen: true },
    },
    noopActions,
    tr,
  );
  const hBusyTexts = nodeTexts(hBusy);
  assert.ok(hBusyTexts.includes("FR:Sync"));
  assert.ok(hBusyTexts.includes("FR:Syncing…"));
  const busyNode = findById(hBusy, "am-refresh-busy");
  assert.equal(busyNode.calls.w, undefined, "#am-refresh-busy must not use fixed w(54)");
  assert.deepEqual(busyNode.calls.min_w?.[0], [54]);
  assert.deepEqual(busyNode.calls.max_w?.[0], [92]);
  assert.deepEqual(busyNode.calls.px?.[0], [6]);

  // 3. primitives.js: CommandBox, NoticeBanner (tr.msg), MachineStatusBanner (tr.msg + whitespace_normal)
  const cmdTexts = nodeTexts(primitivesMod.renderCommandBox(t, { id: "x", command: "echo hi", copied: true, mono: "Mono", onCopy: () => {}, tr }));
  assert.ok(cmdTexts.includes("FR:Copied"));
  const noticeTexts = nodeTexts(primitivesMod.renderNoticeBanner(t, { level: "success", text: msg("notice.cliInstalled") }, () => {}, tr));
  assert.ok(noticeTexts.includes("FR:Installed herdr-accounts."));

  const loadingBanner = primitivesMod.renderMachineStatusBanner(t, { cliState: "loading", machineLayout: "loading", tr });
  assert.ok(nodeTexts(loadingBanner).includes("FR:Connecting to Machine…"));
  const loadingTextNode = walkNodes(loadingBanner).find((n) => n.children.includes("FR:Connecting to Machine…"));
  assert.ok(loadingTextNode.calls.flex_1 && loadingTextNode.calls.min_w && loadingTextNode.calls.whitespace_normal);

  const errBannerTexts = nodeTexts(
    primitivesMod.renderMachineStatusBanner(t, { cliState: "error", machineLayout: "ready", statusError: { message: msg("error.timedOut") }, busy: false, onRetry: () => {}, tr }),
  );
  assert.ok(errBannerTexts.includes("FR:herdr-accounts timed out before completing."));
  assert.ok(errBannerTexts.includes("FR:Retry"));

  // 4. install-card.js: missing + outdated + footer flex_wrap()
  const missingCard = installCardMod.renderCliMissingCard(t, {
    install: { busy: true, step: msg("installer.step.starting"), error: msg("install.failed"), manualCommand: "curl x", canInstall: false },
    machine: null,
    copiedId: null,
    manualOpen: false,
    mono: "Mono",
    busy: true,
    actions: noopActions,
    tr,
  });
  const missingTexts = nodeTexts(missingCard);
  assert.ok(missingTexts.includes("FR:herdr-accounts is not installed"));
  assert.ok(missingTexts.includes("FR:Installing"));
  assert.ok(missingTexts.includes("FR:Check Again"));
  assert.ok(missingTexts.some((x) => x.includes("FR:Starting")));
  const missingRoot = findById(missingCard, "am-cli-missing");
  const missingFooter = missingRoot.children.at(-1).__node;
  assert.ok(missingFooter.calls.flex_wrap, "#am-cli-missing footer row must wrap at 320px");

  // 5. quota-bars.js: uses resetsNow (NOT resetText === 'now') + min_w(20)
  const qNow = quotaBarsMod.renderQuotaWindowRow(
    t,
    "default",
    { id: "5h", label: "5h", usedPct: 90, critical: true, resetsNow: true, resetText: "maintenant" },
    "Mono",
    tr,
  );
  assert.ok(nodeTexts(qNow).includes("FR:resets now"));
  const qLabelNode = walkNodes(qNow).find((n) => n.children.includes("5h"));
  assert.equal(qLabelNode.calls.w, undefined, "win.label must use min_w(20), not fixed w(20)");
  assert.deepEqual(qLabelNode.calls.min_w?.[0], [20]);

  const qLater = quotaBarsMod.renderQuotaWindowRow(
    t,
    "default",
    { id: "7d", label: "7d", usedPct: 20, critical: false, resetsNow: false, resetText: "2 h" },
    "Mono",
    tr,
  );
  assert.ok(nodeTexts(qLater).includes("FR:in 2 h"));

  // 6. native-override-block.js
  const natTexts = nodeTexts(
    nativeOverrideMod.renderNativeOverrideBlock(
      t,
      { nativeOverride: { file: "/s.json", keys: ["ANTHROPIC_API_KEY"], text: "FR:override", canRestore: false, guidance: "rm" } },
      { copiedId: null, mono: "Mono", busy: false, actions: noopActions, tr },
    ),
  );
  assert.ok(natTexts.includes("FR:! Native settings override Default"));
  assert.ok(natTexts.includes("FR:Copy fix"));
  assert.ok(natTexts.includes("FR:Copy the file and the keys to remove"));

  // 7. magpie-link-card.js + link-override-editor.js + link-quota.js + magpie-section.js
  const linkCard = {
    id: "magpie-a",
    title: "Alpha",
    isActive: true,
    effort: "high",
    liveSessionCount: 2,
    metaText: "FR:effort high · FR:2 live",
    overrideCount: 1,
    mapping: [{ key: "main", tier: "FR:Main", model: "p/m1", effort: "", overridden: true }],
    tiers: [{ key: "main", tier: "FR:Main", model: "p/m1", overridden: true, selected: true }],
    gateway: { tone: "warning", label: "FR:Gateway not running" },
    quota: { provider: "", balance: "$5", windows: [], note: "FR:Balance not available", isError: false, dimmed: false },
    actions: {
      setDefault: { visible: false },
      newTab: { visible: true, disabled: false },
      hide: { visible: true },
      editTiers: { visible: true },
    },
  };
  const editor = {
    accountId: "magpie-a",
    title: "Alpha",
    overrideCount: 1,
    tiers: linkCard.tiers,
    current: linkCard.tiers[0],
    models: { state: "error", fallback: true, message: msg("error.timedOut"), groups: [] },
  };
  const linkHeadingEl = magpieLinkCardMod.renderMagpieLinkHeading(t, noopActions, tr);
  const linkHeadingTexts = nodeTexts(linkHeadingEl);
  assert.ok(linkHeadingTexts.includes("FR:Magpie Links"));
  assert.ok(linkHeadingTexts.includes("FR:follow Magpie Presets live"));
  assert.ok(linkHeadingTexts.includes("FR:Open in Magpie"));
  assert.ok(linkHeadingTexts.includes("FR:Open Magpie's own interface in a terminal to edit Presets"));

  const hiddenRowEl = magpieLinkCardMod.renderHiddenLinksRow(t, { hiddenCount: 0, hiddenExpanded: false }, noopActions, tr);
  const hiddenRowTexts = nodeTexts(hiddenRowEl);
  // French plural rule: 0 uses .one
  assert.ok(hiddenRowTexts.includes("FR:0 hidden Link"));
  assert.ok(hiddenRowTexts.includes("FR:Show"));
  const hiddenExpandedTexts = nodeTexts(
    magpieLinkCardMod.renderHiddenLinksRow(t, { hiddenCount: 2, hiddenExpanded: true }, noopActions, tr),
  );
  assert.ok(hiddenExpandedTexts.includes("FR:2 hidden Links"));
  assert.ok(hiddenExpandedTexts.includes("FR:Fold"));

  const linkEl = magpieLinkCardMod.renderMagpieLinkCard(t, linkCard, "Mono", false, noopActions, editor, tr);
  const linkTexts = nodeTexts(linkEl);
  assert.ok(linkTexts.includes("FR:Active"));
  assert.ok(linkTexts.includes("FR:effort high · FR:2 live"));
  assert.ok(linkTexts.includes("FR:override"));
  assert.ok(linkTexts.includes("FR:Tiers (1)"));
  assert.ok(linkTexts.includes("FR:Hide"));
  assert.ok(linkTexts.includes("FR:New Tab"));
  assert.ok(linkTexts.includes("FR:Provider"));
  assert.ok(linkTexts.includes("FR:Tiers · Alpha"));
  assert.ok(linkTexts.includes("FR:Clear all"));
  assert.ok(linkTexts.includes("FR:Done"));
  assert.ok(linkTexts.includes("FR:herdr-accounts timed out before completing."));
  assert.ok(linkTexts.some((x) => x.includes("FR:Magpie's model list could not be read")));
  assert.ok(findById(linkEl, "am-link-tier-magpie-a-main"), "tier row id must use locale-independent row.key");
  const tierLabelNode = walkNodes(linkEl).find((n) => n.children.includes("FR:Main") && n.calls.min_w);
  assert.deepEqual(tierLabelNode.calls.min_w?.[0], [58]);
  assert.deepEqual(tierLabelNode.calls.max_w?.[0], [86]);
  assert.ok(tierLabelNode.calls.truncate);
  const editorEmptyNode = findById(linkEl, "am-link-editor-empty");
  assert.ok(editorEmptyNode.calls.whitespace_normal, "#am-link-editor-empty must wrap long translated errors");
  const editorFallbackNode = walkNodes(linkEl).find((n) =>
    n.children.some((c) => typeof c === "string" && c.includes("FR:Magpie's model list could not be read")),
  );
  assert.ok(editorFallbackNode.calls.whitespace_normal, "link editor fallback notice must wrap");
  const linkActionsRow = walkNodes(linkEl).find(
    (n) => n.tag === "h_flex" && n.calls.flex_wrap && n.children.some((c) => c?.__node?.calls?.id?.[0]?.[0] === "am-newtab-magpie-a"),
  );
  assert.ok(linkActionsRow, "Magpie Link card action row must flex_wrap() at 320px");

  const orphanRows = magpieSectionMod.renderMagpieSectionRows(
    t,
    {
      orphans: [{ id: "magpie-g", title: "Gone", note: "FR:note", remove: { visible: true, disabled: true, armed: false, label: "FR:Remove" } }],
    },
    false,
    noopActions,
    tr,
  );
  const orphanRemoveNode = findById(orphanRows, "am-remove-magpie-g");
  assert.equal(orphanRemoveNode.calls.w, undefined);
  assert.deepEqual(orphanRemoveNode.calls.min_w?.[0], [58]);
  assert.deepEqual(orphanRemoveNode.calls.px?.[0], [6]);
  assert.ok(nodeTexts(orphanRows).includes("FR:Cannot remove while its sessions are running"));

  // Shared two-step Remove confirmation primitive in views/primitives.js
  assert.equal(typeof primitivesMod.renderRemoveButton, "function", "renderRemoveButton exported from views/primitives.js");
  let armedClicked = 0;
  let confirmedClicked = 0;
  const rmUnarmed = primitivesMod.renderRemoveButton(t, {
    id: "am-remove-demo",
    remove: { visible: true, disabled: false, armed: false, label: "FR:Remove" },
    busy: false,
    onArm: () => { armedClicked += 1; },
    onConfirm: () => { confirmedClicked += 1; },
  });
  rmUnarmed.__node.calls.on_click[0][0](null, {});
  assert.equal(armedClicked, 1);
  assert.equal(confirmedClicked, 0);
  const rmArmed = primitivesMod.renderRemoveButton(t, {
    id: "am-remove-demo",
    remove: { visible: true, disabled: false, armed: true, label: "FR:Remove?" },
    busy: false,
    onArm: () => { armedClicked += 1; },
    onConfirm: () => { confirmedClicked += 1; },
  });
  rmArmed.__node.calls.on_click[0][0](null, {});
  assert.equal(confirmedClicked, 1);
  assert.deepEqual(rmArmed.__node.calls.border_color?.[0], [t.ansi1]);
  assert.equal(
    primitivesMod.renderRemoveButton(t, {
      id: "am-remove-hidden",
      remove: { visible: false, disabled: false, armed: false, label: "FR:Remove" },
    }),
    null,
  );

  // 8. accounts-view.js + endpoint-view.js (consuming unified snap.magpie, no snap.links)
  const accountsTree = accountsViewMod.renderAccountsView(t, {
    snap: {
      cliState: "ok",
      machineLayout: "ready",
      selectedMachine: null,
      busy: null,
      notice: null,
      install: null,
      signingIn: { machine: null, accountId: "work" },
      activeHarness: { id: "claude", displayName: "Claude Code", accountCount: 2 },
      brokenPointer: { detail: "missing", recovery: { accountId: "default", label: "FR:Use Default" } },
      suggestion: { fromId: "default", fromLabel: "FR:Default", toId: "work", toLabel: "work", usedPct: 95, windowLabel: "5h", resetsNow: true, resetText: "maintenant" },
      cards: [
        {
          id: "work",
          kind: "oauth-profile",
          isActive: false,
          isSignedIn: true,
          liveSessionCount: 2,
          metaText: "FR:2 live",
          showQuotaBars: false,
          quota: { windows: [], subtitle: null },
          actions: {
            signIn: { visible: false },
            setDefault: { visible: true },
            newTab: { visible: true },
            sync: { visible: true },
            remove: { visible: true, disabled: true, disabledHint: "2 live", liveSessionCount: 2, armed: false, label: "FR:Remove" },
          },
        },
        {
          id: "ep1",
          kind: "api-endpoint",
          isActive: true,
          isSignedIn: true,
          liveSessionCount: 0,
          metaText: "FR:API · 0 live",
          endpoint: { modelsLine: "m1", keyLine: "FR:Key stored", needsKey: false, keySource: "stored", keyState: "stored" },
          actions: {
            setKey: { primary: false, pending: false },
            setDefault: { visible: false },
            newTab: { visible: true },
            sync: { visible: false },
            remove: { visible: true, disabled: false, armed: false, liveSessionCount: 0, label: "FR:Remove" },
          },
        },
      ],
      magpie: {
        visible: true,
        state: "available",
        gateway: null,
        visibleLinks: [linkCard],
        hiddenLinks: [{ ...linkCard, id: "magpie-b", title: "Beta", hidden: true }],
        hiddenCount: 1,
        hiddenExpanded: false,
        editor: null,
        unavailable: null,
        notice: null,
        orphans: [{ id: "magpie-g", title: "Gone", note: "FR:note", remove: { visible: true, disabled: false, armed: false, label: "FR:Remove" } }],
      },
      ui: {
        copiedId: null,
        profileInputFocused: false,
        endpointForm: {
          open: true,
          anchorId: "am-endpoint-new",
          mode: "create",
          accountId: null,
          effort: "",
          keySource: "stored",
          errors: { id: msg("endpoint.validation.idEmpty"), _form: msg("error.cliCommandFailed") },
          submitting: false,
        },
      },
    },
    mono: "Mono",
    profileInput: { value: () => "" },
    endpointInputs: fakeInputs,
    actions: noopActions,
    tr,
  });
  assert.ok(findById(accountsTree, "am-magpie-links-heading"), "accounts view renders unified snap.magpie heading");
  assert.ok(findById(accountsTree, "am-card-magpie-a"), "accounts view renders visibleLinks from snap.magpie");
  assert.ok(findById(accountsTree, "am-hidden-links-row"), "accounts view renders folded hiddenLinks row from snap.magpie");
  assert.equal(findById(accountsTree, "am-card-magpie-b"), null, "folded hidden Link stays hidden until expanded");
  assert.ok(findById(accountsTree, "am-orphan-magpie-g"), "accounts view renders orphans from snap.magpie");
  const accTexts = nodeTexts(accountsTree);
  assert.ok(accTexts.includes("FR:! FR:Default is at 95% (5h, resets now)"));
  assert.ok(accTexts.includes("FR:Switch to work"));
  assert.ok(accTexts.includes("FR:Dismiss"));
  assert.ok(accTexts.includes("FR:! Active Pointer is broken: plain `claude` launches are refused"));
  assert.ok(accTexts.includes("FR:Waiting for sign-in to work… Complete sign-in in the Sign-in Terminal tab."));
  assert.ok(accTexts.includes("FR:Cannot remove while 2 sessions are running"));
  assert.ok(accTexts.includes("FR:Remove disabled · 2 live sessions running"));
  assert.ok(accTexts.includes("FR:+ New profile"));
  assert.ok(accTexts.includes("FR:Create"));
  assert.ok(accTexts.includes("FR:+ API endpoint…"));
  assert.ok(accTexts.includes("FR:New API endpoint"));
  assert.ok(accTexts.includes("FR:Enter an Account id."));
  assert.ok(accTexts.includes("FR:herdr-accounts command failed"));
  assert.ok(accTexts.includes("FR:Close (Esc)"));
  assert.ok(accTexts.includes("FR:Cancel"));
  const rmWork = findById(accountsTree, "am-remove-work");
  assert.equal(rmWork.calls.w, undefined);
  assert.deepEqual(rmWork.calls.min_w?.[0], [58]);
  assert.deepEqual(rmWork.calls.px?.[0], [6]);
  assert.ok(rmWork.children.includes("FR:Remove"));
  const opusFieldLabel = walkNodes(accountsTree).find((n) => n.children.includes("FR:Opus tier"));
  assert.deepEqual(opusFieldLabel.calls.w?.[0], [84]);
  assert.ok(opusFieldLabel.calls.truncate);
  assert.deepEqual(opusFieldLabel.calls.tooltip?.[0], ["FR:Opus tier"]);

  // 9. routing-view.js + shell-hook-section.js
  const routingTree = routingViewMod.renderRoutingView(t, {
    snap: {
      cliState: "ok",
      machineLayout: "ready",
      busy: false,
      notice: null,
      install: null,
      settings: { autoQuota: true },
      routing: {
        healthKind: "warning",
        title: "FR:Shim shadowed",
        subtitle: "FR:Shadowed",
        warningCode: "shim_shadowed",
        shimPath: "/a/claude",
        resolvedCommand: "/b/claude",
        fixCommand: "export PATH=...",
        shellInitCommand: "eval ...",
        shimInstalled: false,
      },
      shellHook: {
        supported: true,
        loading: false,
        state: "installed",
        file: "~/.zshrc",
        block: "# hook",
        canDisable: true,
        canEnable: false,
        busy: false,
        message: { level: "warning", text: msg("hook.message.added", { file: "~/.zshrc" }) },
        inactiveReason: msg("hook.inactive.alias"),
        error: msg("error.cliMissing"),
      },
      ui: { copiedId: null },
    },
    mono: "Mono",
    actions: noopActions,
    tr,
  });
  const rtTexts = nodeTexts(routingTree);
  assert.ok(rtTexts.includes("FR:Routing Health"));
  assert.ok(rtTexts.includes("FR:Expected: /a/claude"));
  assert.ok(rtTexts.includes("FR:Resolved: /b/claude"));
  assert.ok(rtTexts.includes("FR:Shell Hook (Recommended)"));
  assert.ok(rtTexts.includes("FR:Account Manager added these lines to ~/.zshrc:"));
  assert.ok(rtTexts.includes("FR:Disable Shell Hook"));
  assert.ok(rtTexts.includes("FR:Added to ~/.zshrc. Takes effect in new shells."));
  assert.ok(rtTexts.includes("FR:herdr-accounts is not installed on this Machine."));
  assert.ok(rtTexts.includes("FR:PATH Shim (Optional · Fish / IDEs)"));
  assert.ok(rtTexts.includes("FR:Install PATH Shim"));
  assert.ok(rtTexts.includes("FR:Quota Probing"));
  assert.ok(rtTexts.includes("FR:Maintenance"));
  assert.ok(rtTexts.includes("FR:Sync All Profiles"));
});

test("all 8 built-in catalogs translate live projections, descriptors, plurals, and match mod.json", () => {
  const modJson = JSON.parse(readFileSync(new URL("../mods/account-manager/mod.json", import.meta.url), "utf8"));
  for (const { code } of SUPPORTED_LOCALES) {
    const tr = createTranslator(code);
    if (code !== "en") {
      assert.equal(modJson.arborSettings.titles[code], tr("header.tab.accounts"), `${code} mod.json tab title matches header.tab.accounts`);
      assert.notEqual(tr("header.tab.accounts"), EN["header.tab.accounts"], `${code} translates header.tab.accounts`);
      assert.notEqual(tr("routing.section.health"), EN["routing.section.health"], `${code} translates routing.section.health`);
    }
    const routing = projectRoutingView({ id: "claude", routing: { mode: "explicit-only" } }, tr);
    const footer = formatFooterStatus({ settings: { autoQuota: true }, lastQuotaAge: "" }, tr);
    const rendered = localizeMessage(
      code,
      msg("installer.step.downloading", { version: "0.1.0" }),
    );
    assert.ok(routing.title.length > 0 && !routing.title.includes("[object Object]"));
    assert.ok(footer.length > 0 && !footer.includes("[object Object]"));
    assert.ok(rendered.includes("0.1.0") && !rendered.includes("[object Object]"));
    if (code !== "en") {
      assert.notEqual(footer, formatFooterStatus({ settings: { autoQuota: true }, lastQuotaAge: "" }));
    }
  }
  const fr = createTranslator("fr");
  assert.equal(fr.count("accounts.count", 0), "0 compte");
  assert.equal(fr.count("accounts.count", 2), "2 comptes");
});
