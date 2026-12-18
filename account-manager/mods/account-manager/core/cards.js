// Deep Account Cards module (GPUI-free):
// Owns Account kind constants, shared card base projection, uniform localized
// `metaText` formatting across every Account kind (Default Account, Managed
// Profile, API Endpoint Account, Magpie Link), subscription card projection,
// and the kind registry/ordering used by the Accounts tab.
// Zero gpui-kit / gpui-base / herdr imports.

import { DEFAULT_HARNESS, harnessMeta } from "./contract.js";
import { formatQuotaSummary, formatRelativeAge } from "./quota-format.js";
import { projectNativeOverride } from "./native-override.js";
import { projectMagpieLinkCard } from "./magpie-link.js";
import { projectEndpointCard } from "./endpoint.js";
import { createTranslator } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");

// --- Account kinds -----------------------------------------------------------

// Account kinds as herdr-accounts names them in `status --json`, one per
// engine kind resolver (managed profiles, Magpie Links, API Endpoints). The
// Default Account and Managed Profiles are both "oauth-profile"; status from
// an engine that predates kinds reads as "oauth-profile" too.
export const KIND_OAUTH_PROFILE = "oauth-profile";
export const KIND_MAGPIE_LINK = "magpie-link";
export const KIND_API_ENDPOINT = "api-endpoint";
export const DEFAULT_ACCOUNT_KIND = KIND_OAUTH_PROFILE;

export const CARD_GROUP_ACCOUNTS = "accounts";
export const CARD_GROUP_LINKS = "links";

// The kind of a status Account (or card), defaulting like the engine does.
export function accountKind(account) {
  return String(account?.kind || DEFAULT_ACCOUNT_KIND);
}

// --- Shared card base & uniform metaText -------------------------------------

export function liveSessionCountOf(account) {
  return Array.isArray(account?.liveSessions) ? account.liveSessions.length : 0;
}

// "Last launched 5m ago" from the engine's RFC 3339 `lastLaunchedAt`; "" when
// the Account never launched on this Machine (or the time cannot be read).
export function lastLaunchedTextOf(account, now, tr = DEFAULT_TR) {
  const at = Date.parse(String(account?.lastLaunchedAt || ""));
  const age = Number.isFinite(at) && typeof now === "number" ? formatRelativeAge(at, now, tr) : "";
  return age ? tr("card.lastLaunched", { age }) : "";
}

// Uniform pre-formatted, localized metadata line across all four Account kinds.
// Views display `card.metaText` directly without branching on kind or state.
export function formatCardMeta(card, tr = DEFAULT_TR) {
  const kind = accountKind(card);
  const live = Number(card?.liveSessionCount) || 0;
  if (kind === KIND_API_ENDPOINT) {
    return tr("endpoint.meta", { live: tr("card.liveCount", { count: live }) });
  }
  if (kind === KIND_MAGPIE_LINK) {
    const parts = [];
    if (card?.effort) parts.push(tr("magpie.effortValue", { effort: card.effort }));
    if (live > 0) parts.push(tr("card.liveCount", { count: live }));
    return parts.join(" · ");
  }
  if (!card?.isSignedIn) return tr("card.notSignedIn");
  const parts = [];
  if (card?.plan) parts.push(card.plan);
  parts.push(tr("card.liveCount", { count: live }));
  return parts.join(" · ");
}

// `status` is the kind's fallback when status reports none.
export function projectCardBase(
  account,
  { kind, activeAccount = "default", armedRemoveId = null, isDefault = false, status = "", now, tr = DEFAULT_TR } = {},
) {
  const caps = account.capabilities ?? {};
  const isActive = account.id === activeAccount;
  const liveSessionCount = liveSessionCountOf(account);
  const canRemove = Boolean(caps.canRemove);
  const removeDisabled = liveSessionCount > 0;
  const removeArmed = canRemove && !removeDisabled && armedRemoveId === account.id;
  return {
    caps,
    isActive,
    liveSessionCount,
    canRemove,
    removeDisabled,
    removeArmed,
    fields: {
      id: account.id,
      kind,
      isDefault,
      isActive,
      status: account.status || status,
      liveSessionCount,
      lastLaunchedText: lastLaunchedTextOf(account, now, tr),
    },
  };
}

// The Remove action of a removable card; Live Sessions disable it (F6).
export function removeAction(base, confirmCopy, tr = DEFAULT_TR) {
  return {
    visible: base.canRemove,
    disabled: base.removeDisabled,
    disabledHint: base.removeDisabled ? tr("card.liveCount", { count: base.liveSessionCount }) : null,
    liveSessionCount: base.liveSessionCount,
    armed: base.removeArmed,
    label: base.removeArmed ? tr("action.removeConfirm") : tr("action.remove"),
    confirmCopy,
  };
}

// --- Subscription card projection --------------------------------------------

function projectAccountWarning(account, tr) {
  const code = account?.warningCode ? String(account.warningCode) : "";
  if (!code) return null;
  const detail = account?.warningDetail ? String(account.warningDetail) : "";
  if (code === "agy_incompatible") {
    return {
      code,
      blocking: true,
      title: tr("antigravity.incompatibleTitle"),
      detail: detail || tr("antigravity.incompatibleDetail"),
    };
  }
  if (code === "binary_not_found") {
    return {
      code,
      blocking: true,
      title: tr("antigravity.binaryNotFoundTitle"),
      detail: detail || tr("antigravity.binaryNotFoundDetail"),
    };
  }
  if (code === "file_token_storage_unconfirmed") {
    return {
      code,
      blocking: false,
      title: tr("antigravity.logUnconfirmedTitle"),
      detail,
    };
  }
  return null;
}

function projectSubscriptionCard(
  account,
  {
    harnessId = DEFAULT_HARNESS,
    activeAccount = "default",
    quotaEntry = null,
    signingInAccountId = null,
    armedRemoveId = null,
    now = 0,
    tr = DEFAULT_TR,
  } = {},
) {
  const meta = harnessMeta(harnessId);
  const kind = accountKind(account);
  const base = projectCardBase(account, {
    kind,
    activeAccount,
    armedRemoveId,
    isDefault: Boolean(account.isDefault),
    status: "needs_auth",
    now,
    tr,
  });
  const { caps, isActive, liveSessionCount } = base;
  const isSignedIn = account.loggedIn === true && account.status === "ready";
  const isSigningIn = signingInAccountId === account.id;
  const quota = formatQuotaSummary(quotaEntry, now, tr);
  const warning = projectAccountWarning(account, tr);
  const blockedByCompat = Boolean(warning?.blocking);

  // F4: stale keeps signed-in state & dimmed last-known bars with NO Sign in CTA.
  // Only unsigned accounts or auth_expired (401/403 on non-expired token) prompt Sign in.
  const needsSignIn = !isSignedIn || quota.showSignIn;
  const canSignIn = Boolean(caps.canSignIn) && needsSignIn && !blockedByCompat;
  const canSetDefault = !isActive && Boolean(caps.canSetDefault) && isSignedIn && !blockedByCompat;
  const canLaunchTab = Boolean(caps.canLaunchTab) && isSignedIn && !blockedByCompat;

  const plan = account.plan || quotaEntry?.plan || quotaEntry?.lastValidPlan || "";
  const showQuotaBars = isSignedIn && !blockedByCompat && !quota.omitBars && (quota.windows.length > 0 || quota.subtitle !== null);

  const duplicateOf = Array.isArray(account.duplicateOf) ? account.duplicateOf.filter(Boolean).map(String) : [];
  const duplicateWarning = duplicateOf.length > 0 ? tr("antigravity.duplicateEmail", { accounts: duplicateOf.join(", ") }) : "";

  const defaultSubtitle = tr(meta.defaultSubtitleKey);
  const removeConfirmCopy = tr(meta.removeConfirmKey);

  return {
    ...base.fields,
    isSignedIn,
    surface: isSignedIn && !blockedByCompat ? "raised" : "surface",
    email: account.email || "",
    org: account.org || "",
    plan,
    metaText: formatCardMeta({ kind, isSignedIn, plan, liveSessionCount }, tr),
    identitySubtitle:
      account.identitySubtitle ||
      (isSignedIn ? "" : account.isDefault ? defaultSubtitle : tr("subscription.isolatedSubtitle")),
    syncState: account.syncState || "",
    showQuotaBars,
    quota,
    nativeOverride: projectNativeOverride(account, tr),
    duplicateOf,
    duplicateWarning,
    warning,
    actions: {
      setDefault: {
        visible: canSetDefault,
        primary: canSetDefault && !canSignIn,
      },
      signIn: {
        visible: canSignIn,
        primary: canSignIn,
        pending: isSigningIn,
        label: isSigningIn ? tr("action.waitingForSignIn") : tr("action.signIn"),
      },
      newTab: {
        visible: canLaunchTab,
      },
      sync: {
        visible: Boolean(caps.canSync),
      },
      remove: removeAction(base, removeConfirmCopy, tr),
    },
  };
}

// --- Kind registry & ordering ------------------------------------------------

// project(account, context) -> card. The context carries activeAccount,
// quotaEntry, now, signingInAccountId, armedRemoveId, settingKeyAccountId, and
// the Harness's `magpie` state; each kind reads what it needs.
const ACCOUNT_KINDS = Object.freeze({
  [KIND_OAUTH_PROFILE]: Object.freeze({
    group: CARD_GROUP_ACCOUNTS,
    project: projectSubscriptionCard,
  }),
  [KIND_MAGPIE_LINK]: Object.freeze({
    group: CARD_GROUP_LINKS,
    project: (account, context) => projectMagpieLinkCard(account, context),
  }),
  [KIND_API_ENDPOINT]: Object.freeze({
    group: CARD_GROUP_ACCOUNTS,
    project: (account, context) => projectEndpointCard(account, context),
  }),
});

export function cardKind(kind) {
  return Object.hasOwn(ACCOUNT_KINDS, kind) ? ACCOUNT_KINDS[kind] : ACCOUNT_KINDS[DEFAULT_ACCOUNT_KIND];
}

export function cardGroup(card) {
  return cardKind(card?.kind).group;
}

export function isLinkCard(card) {
  return cardGroup(card) === CARD_GROUP_LINKS;
}

export function projectCard(account, context = {}) {
  return cardKind(account?.kind).project(account, context);
}

// Cards of the "accounts" group keep their status order; Link cards follow.
export function orderCardsByGroup(cards) {
  return [...cards.filter((c) => !isLinkCard(c)), ...cards.filter(isLinkCard)];
}

// Every card of one Harness, ordered by group.
export function projectHarnessCards(harness, { quotaMap = {}, ...context } = {}) {
  if (!harness) return [];
  return orderCardsByGroup(
    harness.accounts.map((account) =>
      projectCard(account, {
        ...context,
        harnessId: harness.id,
        activeAccount: harness.activeAccount,
        quotaEntry: quotaMap[account.id] ?? null,
        magpie: harness.magpie,
      }),
    ),
  );
}

// True when any Harness lists an Account of this kind.
export function harnessesHaveKind(harnessesMap, kind) {
  return Object.values(harnessesMap ?? {}).some((h) => (h?.accounts ?? []).some((a) => a?.kind === kind));
}
