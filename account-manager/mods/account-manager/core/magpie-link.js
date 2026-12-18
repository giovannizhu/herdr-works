// Deep Magpie Link domain module (pure, GPUI-free).
//
// Owns everything for Magpie Links, Link Overrides, Hidden Links, Orphaned
// Links, Machine-level Magpie/gateway status, Link Quota Snapshots, `link`
// verb CLI contracts, and Link preference/editor actions + unified section
// projection. Follows ADR 0005 strictly: reads only what `herdr-accounts`
// reports, never touches Magpie's files, never sees gateway tokens, and
// refuses launches rather than falling back when the gateway is unavailable.

import {
  DEFAULT_HARNESS,
  classifyTransportFailure,
  fallbackCliError,
  parseJsonStdout,
} from "./contract.js";
import { KIND_MAGPIE_LINK, isLinkCard, projectCardBase, removeAction, formatCardMeta } from "./cards.js";
import { machineKey } from "./machine-store.js";
import { normalizeWindow } from "./quota-format.js";
import { TIERS, isTierKey, tierLabel, tierLabelMsg } from "./tiers.js";
import { createTranslator, msg } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");

const MACHINE_STATES = new Set(["absent", "available", "unavailable"]);
const GATEWAY_STATES = new Set(["reachable", "unreachable", "unknown"]);

// --- Status sanitization -----------------------------------------------------

function sanitizeTierMap(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const { key } of TIERS) {
    if (typeof raw[key] === "string" && raw[key]) out[key] = raw[key];
  }
  return out;
}

function sanitizeLiveSessions(raw) {
  return Array.isArray(raw)
    ? raw.filter((s) => s && typeof s === "object").map((s) => ({ pid: Number(s.pid) || 0 }))
    : [];
}

// Status Account `magpie` object -> sanitized Link data, or null for other kinds.
export function sanitizeMagpieLink(raw) {
  if (!raw || typeof raw !== "object") return null;
  const mapping = {};
  for (const { key } of TIERS) mapping[key] = String(raw.mapping?.[key] ?? "");
  return {
    preset: String(raw.preset ?? ""),
    mapping,
    effort: String(raw.effort ?? ""),
    tierEfforts: sanitizeTierMap(raw.tierEfforts),
    hidden: raw.hidden === true,
    overrides: sanitizeTierMap(raw.overrides),
  };
}

// Status Harness `magpie` object -> sanitized Machine-level Magpie state, or
// null when status predates it.
export function sanitizeMagpieMachine(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    state: MACHINE_STATES.has(raw.state) ? raw.state : "unavailable",
    detail: String(raw.detail ?? ""),
    launchSettings: raw.launchSettings === "ok" ? "ok" : "missing",
    gateway: GATEWAY_STATES.has(raw.gateway) ? raw.gateway : "unknown",
    orphans: Array.isArray(raw.orphans)
      ? raw.orphans
          .filter((o) => o && typeof o === "object" && o.id)
          .map((o) => ({
            id: String(o.id),
            preset: String(o.preset ?? ""),
            configDir: String(o.configDir ?? ""),
            liveSessions: sanitizeLiveSessions(o.liveSessions),
          }))
      : [],
  };
}

// --- Gateway state, Link quota & card projection -----------------------------

// The gateway line every Link card shows, or null when status does not say.
export function linkGatewayState(magpie, tr = DEFAULT_TR) {
  if (!magpie || magpie.state !== "available") return null;
  if (magpie.gateway === "reachable") return { state: "reachable", label: tr("magpie.gatewayRunning"), tone: "dim" };
  if (magpie.gateway === "unreachable") {
    return { state: "unreachable", label: tr("magpie.gatewayNotRunning"), tone: "warning" };
  }
  if (magpie.launchSettings === "missing") {
    return { state: "unknown", label: tr("magpie.launchSettingsMissing"), tone: "warning" };
  }
  return null;
}

function linkQuotaNoteFor(entry, tr = DEFAULT_TR) {
  switch (entry.status) {
    case "ok":
      return null;
    case "unsupported":
      return tr("linkQuota.notAvailable");
    case "error":
      return entry.errorCode === "timeout" ? tr("linkQuota.timedOut") : tr("linkQuota.failed");
    default:
      return tr("linkQuota.unavailable");
  }
}

// Link card view-model for a provider reading, or null before the first reading.
// A failed check keeps the last balance and windows, dimmed.
export function projectLinkQuota(entry, now, tr = DEFAULT_TR) {
  if (!entry || typeof entry !== "object") return null;
  const ok = entry.status === "ok";
  const balance = ok ? entry.balance : (entry.balance ?? entry.lastValidBalance ?? null);
  const rawWindows = ok || (entry.windows?.length ?? 0) > 0 ? entry.windows : entry.lastValidWindows;
  const windows = (Array.isArray(rawWindows) ? rawWindows : []).map((w) => normalizeWindow(w, now, tr)).filter(Boolean);
  const isError = entry.status === "error" || (entry.status === "unavailable" && Boolean(entry.errorCode));
  return {
    status: entry.status,
    provider: entry.provider?.name || entry.provider?.id || "",
    balance: balance?.display ?? "",
    windows,
    note: linkQuotaNoteFor(entry, tr),
    isError,
    dimmed: !ok && (Boolean(balance) || windows.length > 0),
  };
}

// Complete card view-model for one Magpie Link. Always applies gateway
// reachability and disabled launch state internally: while the gateway cannot
// be reached a launch would refuse (ADR 0005), so New Tab stays visible but
// disabled while Set Default remains available.
export function projectMagpieLinkCard(
  account,
  { activeAccount = "default", quotaEntry = null, magpie = null, now = 0, tr = DEFAULT_TR } = {},
) {
  const link = account.magpie ?? { preset: "", mapping: {}, effort: "" };
  const base = projectCardBase(account, { kind: KIND_MAGPIE_LINK, activeAccount, status: "ready", now, tr });
  const { caps, isActive } = base;
  const overrides = link.overrides ?? {};
  const mapping = TIERS.filter(({ key }) => link.mapping?.[key]).map(({ key }) => ({
    key,
    tier: tierLabel(key, tr),
    model: link.mapping[key],
    overridden: Boolean(overrides[key]),
    effort: link.tierEfforts?.[key] ?? "",
  }));
  const hidden = Boolean(link.hidden);
  // Every tier, including those left at the agent default, for the override editor.
  const tiers = TIERS.map(({ key }) => ({
    key,
    tier: tierLabel(key, tr),
    model: link.mapping?.[key] ?? "",
    overridden: Boolean(overrides[key]),
  }));
  const gateway = linkGatewayState(magpie, tr);
  const launchBlocked = Boolean(gateway && gateway.state !== "reachable");
  return {
    ...base.fields,
    title: link.preset || account.id,
    metaText: formatCardMeta({ kind: KIND_MAGPIE_LINK, effort: link.effort, liveSessionCount: base.liveSessionCount }, tr),
    mapping,
    tiers,
    effort: link.effort,
    hidden,
    overrideCount: Object.keys(overrides).length,
    gateway,
    quota: projectLinkQuota(quotaEntry, now, tr),
    actions: {
      setDefault: { visible: !isActive && Boolean(caps.canSetDefault), primary: true },
      signIn: { visible: false },
      newTab: { visible: Boolean(caps.canLaunchTab) || launchBlocked, disabled: launchBlocked },
      sync: { visible: false },
      remove: { visible: false },
      hide: { visible: !hidden },
      unhide: { visible: hidden },
      editTiers: { visible: true },
    },
  };
}

// --- Orphaned Links & unified section projection -----------------------------

// An Orphaned Link as the removable Account shape the remove flow expects, or null.
export function orphanAsAccount(magpie, id) {
  const o = magpie?.orphans?.find((x) => x.id === id);
  if (!o) return null;
  return { id: o.id, kind: KIND_MAGPIE_LINK, capabilities: { canRemove: true }, liveSessions: o.liveSessions };
}

// Unified Magpie section view-model consumed by the Accounts view: visible
// Link cards, folded Hidden Links, Link Override editor state, gateway /
// unavailable / skipped-Preset notices, and Orphaned Links. Hidden on a
// Machine without Magpie.
export function projectMagpieSection(
  harness,
  {
    cards = [],
    hiddenExpanded = false,
    editor = null,
    armedRemoveId = null,
    tr = DEFAULT_TR,
  } = {},
) {
  const magpie = harness?.magpie ?? null;
  const linkCards = Array.isArray(cards) ? cards.filter(isLinkCard) : [];
  const visibleLinks = [];
  const hiddenLinks = [];
  for (const card of linkCards) {
    if (card.hidden) hiddenLinks.push(card);
    else visibleLinks.push(card);
  }
  const unavailable =
    magpie?.state === "unavailable"
      ? { label: tr("magpie.unavailable"), detail: magpie.detail || tr("magpie.filesUnreadable") }
      : null;
  // An available Magpie with a detail names Presets the engine skipped.
  const notice =
    magpie?.state === "available" && magpie.detail
      ? { label: tr("magpie.somePresetsSkipped"), detail: magpie.detail }
      : null;
  const orphans = (magpie?.orphans ?? []).map((o) => {
    const base = projectCardBase(orphanAsAccount(magpie, o.id), {
      kind: KIND_MAGPIE_LINK,
      armedRemoveId,
      tr,
    });
    const live = base.liveSessionCount;
    return {
      id: o.id,
      title: o.preset || o.id,
      note: live > 0 ? tr("magpie.orphanLive", { count: live }) : tr("magpie.orphanKept"),
      remove: removeAction(base, tr("magpie.orphanRemoveConfirm"), tr),
    };
  });
  return {
    visible: linkCards.length > 0 || orphans.length > 0 || Boolean(unavailable) || Boolean(notice),
    state: magpie?.state ?? "unknown",
    gateway: linkGatewayState(magpie, tr),
    visibleLinks,
    hiddenLinks,
    hiddenCount: hiddenLinks.length,
    hiddenExpanded: Boolean(hiddenExpanded),
    editor,
    unavailable,
    notice,
    orphans,
  };
}

// --- `link` verb CLI contract ------------------------------------------------

export function linkHiddenArgs(accountId, hidden, harness = DEFAULT_HARNESS) {
  return ["link", hidden ? "hide" : "unhide", "--harness", harness || DEFAULT_HARNESS, String(accountId), "--json"];
}

export function linkOverrideArgs(accountId, tier, model, harness = DEFAULT_HARNESS) {
  return [
    "link",
    "override",
    "--harness",
    harness || DEFAULT_HARNESS,
    String(accountId),
    "--tier",
    String(tier),
    "--model",
    String(model),
    "--json",
  ];
}

// A null tier clears every override of the Link.
export function linkClearArgs(accountId, tier, harness = DEFAULT_HARNESS) {
  const which = tier ? ["--tier", String(tier)] : ["--all"];
  return ["link", "clear", "--harness", harness || DEFAULT_HARNESS, String(accountId), ...which, "--json"];
}

export function linkModelsArgs(harness = DEFAULT_HARNESS) {
  return ["link", "models", "--harness", harness || DEFAULT_HARNESS, "--json"];
}

function sanitizeOverrides(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw)) {
    if (isTierKey(key) && typeof value === "string" && value) out[key] = value;
  }
  return out;
}

export function parseLinkPrefsOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.linkPrefs"));
  if (transport) return { ok: false, kind: transport.kind, result: null, error: transport.error };
  const doc = parseJsonStdout(outcome);
  if (outcome.code !== 0 || !doc || typeof doc.account !== "string") {
    return { ok: false, kind: "error", result: null, error: fallbackCliError(outcome, msg("error.title.linkPrefs")) };
  }
  return {
    ok: true,
    kind: "ok",
    result: {
      account: doc.account,
      preset: String(doc.preset ?? ""),
      hidden: doc.hidden === true,
      overrides: sanitizeOverrides(doc.overrides),
    },
    error: null,
  };
}

function sanitizeModel(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.model !== "string" || !raw.model.includes("/")) return null;
  return {
    model: raw.model,
    name: typeof raw.name === "string" ? raw.name : "",
    group: typeof raw.group === "string" ? raw.group : "",
    efforts: Array.isArray(raw.efforts) ? raw.efforts.filter((e) => typeof e === "string") : [],
  };
}

// `link models --json` -> { models, source }. Source "listing" is Magpie's
// model listing; "capabilities" is the fallback table; "none" means neither.
export function parseLinkModelsOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.linkModels"));
  if (transport) return { ok: false, kind: transport.kind, result: null, error: transport.error };
  const doc = parseJsonStdout(outcome);
  if (outcome.code !== 0 || !doc || !Array.isArray(doc.models)) {
    return { ok: false, kind: "error", result: null, error: fallbackCliError(outcome, msg("error.title.linkModels")) };
  }
  return {
    ok: true,
    kind: "ok",
    result: { models: doc.models.map(sanitizeModel).filter(Boolean), source: String(doc.source ?? "none") },
    error: null,
  };
}

// Groups models in the order Magpie lists them, marking `current`.
export function groupLinkModels(models, current = "") {
  const groups = [];
  const byName = new Map();
  for (const m of models) {
    let group = byName.get(m.group);
    if (!group) {
      group = { name: m.group, models: [] };
      byName.set(m.group, group);
      groups.push(group);
    }
    group.models.push({ model: m.model, label: m.name || m.model, efforts: m.efforts, current: m.model === current });
  }
  return groups;
}

// --- Magpie Link actions, override editor & section snapshot -----------------

export function createMagpieLinks({
  runCliMutation,
  execCli,
  getSelectedMachine = () => null,
  getHarness = () => DEFAULT_HARNESS,
} = {}) {
  let hiddenExpanded = false;
  let editor = null; // { machine, accountId, tier }
  const modelsByMachine = new Map(); // machineKey -> { state, source, models, message }

  const mutate = (tag, args, buildNotice, opts) => runCliMutation(tag, args, parseLinkPrefsOutcome, buildNotice, opts);
  const nameOf = (result) => result.preset || result.account;

  function toggleHiddenLinks() {
    hiddenExpanded = !hiddenExpanded;
  }

  function hideLink(accountId, opts) {
    return mutate(
      "link",
      linkHiddenArgs(accountId, true, getHarness()),
      ({ result }) => ({
        level: "success",
        text: msg("notice.linkHidden", { name: nameOf(result) }),
      }),
      opts,
    );
  }

  function unhideLink(accountId, opts) {
    return mutate(
      "link",
      linkHiddenArgs(accountId, false, getHarness()),
      ({ result }) => ({
        level: "success",
        text: msg("notice.linkShown", { name: nameOf(result) }),
      }),
      opts,
    );
  }

  function setLinkOverride(accountId, tier, model, opts) {
    return mutate(
      "link",
      linkOverrideArgs(accountId, tier, model, getHarness()),
      ({ result }) => ({
        level: "success",
        text: msg("notice.linkOverrideSet", { tier: tierLabelMsg(tier), name: nameOf(result), model }),
      }),
      opts,
    );
  }

  // A null tier clears every override.
  function clearLinkOverride(accountId, tier = null, opts) {
    return mutate(
      "link",
      linkClearArgs(accountId, tier, getHarness()),
      ({ result }) => ({
        level: "success",
        text: tier
          ? msg("notice.linkTierReset", { tier: tierLabelMsg(tier), name: nameOf(result) })
          : msg("notice.linkAllReset", { name: nameOf(result) }),
      }),
      opts,
    );
  }

  // --- Override editor -------------------------------------------------------

  async function loadModels(machine, { onProgress = null } = {}) {
    const key = machineKey(machine);
    const cached = modelsByMachine.get(key);
    if (cached && cached.state !== "error") return;
    modelsByMachine.set(key, { state: "loading", source: "", models: [], message: "" });
    onProgress?.();
    const parsed = parseLinkModelsOutcome(await execCli(machine, linkModelsArgs(getHarness())));
    if (!parsed.ok) {
      modelsByMachine.set(key, { state: "error", source: "", models: [], message: parsed.error.message });
    } else {
      const { models, source } = parsed.result;
      modelsByMachine.set(key, { state: models.length ? "ready" : "empty", source, models, message: "" });
    }
    onProgress?.();
  }

  async function openLinkEditor(accountId, opts) {
    const machine = getSelectedMachine();
    editor = { machine, accountId: String(accountId), tier: "main" };
    opts?.onProgress?.();
    await loadModels(machine, opts);
  }

  function selectLinkEditorTier(tier) {
    if (!editor || !isTierKey(tier)) return;
    editor = { ...editor, tier };
  }

  function closeLinkEditor() {
    if (!editor) return false;
    editor = null;
    return true;
  }

  function pickLinkEditorModel(model, opts) {
    if (!editor) return null;
    return setLinkOverride(editor.accountId, editor.tier, model, opts);
  }

  function resetLinkEditorTier(opts) {
    if (!editor) return null;
    return clearLinkOverride(editor.accountId, editor.tier, opts);
  }

  function resetLinkEditorAll(opts) {
    if (!editor) return null;
    return clearLinkOverride(editor.accountId, null, opts);
  }

  function projectEditor(cards, machine) {
    if (!editor || machineKey(editor.machine) !== machineKey(machine)) return null;
    const card = cards.find((c) => isLinkCard(c) && c.id === editor.accountId);
    if (!card) return null;
    const tiers = (card.tiers ?? []).map((t) => ({ ...t, selected: t.key === editor.tier }));
    const current = tiers.find((t) => t.selected) ?? null;
    const m = modelsByMachine.get(machineKey(machine)) ?? { state: "loading", source: "", models: [], message: "" };
    return {
      accountId: card.id,
      title: card.title,
      tier: editor.tier,
      tiers,
      current,
      overrideCount: card.overrideCount ?? 0,
      models: {
        state: m.state,
        fallback: m.source === "capabilities",
        message: m.message,
        groups: groupLinkModels(m.models, current?.model ?? ""),
      },
    };
  }

  // Unified Magpie section view-model for Panel Session's snapshot.
  function snapshot(harness, cards, { machine = getSelectedMachine(), armedRemoveId = null, tr = DEFAULT_TR } = {}) {
    return projectMagpieSection(harness, {
      cards,
      hiddenExpanded,
      editor: projectEditor(cards, machine),
      armedRemoveId,
      tr,
    });
  }

  return {
    snapshot,
    actions: {
      toggleHiddenLinks,
      hideLink,
      unhideLink,
      setLinkOverride,
      clearLinkOverride,
      openLinkEditor,
      selectLinkEditorTier,
      closeLinkEditor,
      pickLinkEditorModel,
      resetLinkEditorTier,
      resetLinkEditorAll,
    },
  };
}
