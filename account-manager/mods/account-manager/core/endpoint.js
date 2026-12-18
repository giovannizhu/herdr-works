// API Endpoint Accounts ("api-endpoint"): status sanitizing, the create/edit
// form draft and its validation, CLI argv for `endpoint create|edit`, and the
// card projection.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).
//
// The mod holds no secrets and reads none: the form never has a key field.
// A stored key is entered in a Herdr terminal running `endpoint set-key`,
// which reads it from a hidden prompt; an environment-variable key is only
// named here and read by herdr-accounts at launch.

import { TIERS } from "./tiers.js";
import { DEFAULT_HARNESS, PROFILE_NAME_RE, RESERVED_PROFILE_NAMES, parseEndpointOutcome } from "./contract.js";
import { KIND_API_ENDPOINT, projectCardBase, removeAction, formatCardMeta } from "./cards.js";
import { createTranslator, msg } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");

// "" keeps the Harness default.
export const ENDPOINT_EFFORTS = Object.freeze(["", "low", "medium", "high", "xhigh", "max"]);

export const KEY_SOURCES = Object.freeze(["stored", "env"]);

const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const MODEL_RE = /^[^\s\x00-\x1f\x7f]{1,200}$/;

function str(v) {
  return typeof v === "string" ? v : "";
}

// --- status ----------------------------------------------------------------

// Whitelists the key-free endpoint block of `status --json`. Unknown fields
// are dropped, so nothing secret could pass even if a future CLI added one.
export function sanitizeEndpoint(raw) {
  if (!raw || typeof raw !== "object") return null;
  const models = {};
  for (const tier of TIERS) models[tier.key] = str(raw.models?.[tier.key]);
  const keySource = raw.keySource === "env" ? "env" : "stored";
  const keyState = ["stored", "missing", "env"].includes(raw.keyState) ? raw.keyState : "missing";
  return {
    displayName: str(raw.displayName),
    baseUrl: str(raw.baseUrl),
    models,
    effort: str(raw.effort),
    auth: raw.auth === "x-api-key" ? "x-api-key" : "bearer",
    keySource,
    keyEnv: str(raw.keyEnv),
    keyStore: str(raw.keyStore),
    keyState,
  };
}

export function endpointHost(baseUrl) {
  const m = /^[a-z]+:\/\/([^/?#]+)/i.exec(str(baseUrl));
  return m ? m[1] : str(baseUrl);
}

// --- form draft --------------------------------------------------------------

export function emptyEndpointDraft() {
  const models = {};
  for (const tier of TIERS) models[tier.key] = "";
  return { id: "", displayName: "", baseUrl: "", models, effort: "", keySource: "stored", keyEnv: "" };
}

export function draftFromAccount(account) {
  const ep = account?.endpoint ?? sanitizeEndpoint({});
  const draft = emptyEndpointDraft();
  draft.id = str(account?.id);
  draft.displayName = ep.displayName === draft.id ? "" : ep.displayName;
  draft.baseUrl = ep.baseUrl;
  for (const tier of TIERS) draft.models[tier.key] = ep.models?.[tier.key] ?? "";
  draft.effort = ep.effort;
  draft.keySource = ep.keySource;
  draft.keyEnv = ep.keyEnv;
  return draft;
}

function trimDraft(draft) {
  const out = emptyEndpointDraft();
  out.id = str(draft?.id).trim();
  out.displayName = str(draft?.displayName).trim();
  out.baseUrl = str(draft?.baseUrl).trim();
  for (const tier of TIERS) out.models[tier.key] = str(draft?.models?.[tier.key]).trim();
  out.effort = ENDPOINT_EFFORTS.includes(draft?.effort) ? draft.effort : "";
  out.keySource = draft?.keySource === "env" ? "env" : "stored";
  out.keyEnv = str(draft?.keyEnv).trim();
  return out;
}

// Returns { ok, draft (trimmed), errors: { field: message } } where field is
// id | displayName | baseUrl | model.<tier> | keyEnv.
// Plain http is safe for the key only to this Machine (the engine refuses
// other hosts unless --allow-insecure-http is given on the command line).
function isLoopbackHost(host) {
  const h = host.replace(/:\d+$/, "").toLowerCase();
  return h === "localhost" || h === "[::1]" || /^127(\.\d{1,3}){3}$/.test(h);
}

export function validateEndpointDraft(rawDraft, { mode = "create", existingIds = [], originalBaseUrl = "" } = {}) {
  const draft = trimDraft(rawDraft);
  const errors = {};
  if (mode === "create") {
    if (!draft.id) errors.id = msg("endpoint.validation.idEmpty");
    else if (!PROFILE_NAME_RE.test(draft.id)) errors.id = msg("endpoint.validation.idInvalid");
    else if (RESERVED_PROFILE_NAMES.has(draft.id.toLowerCase())) errors.id = msg("endpoint.validation.idReserved", { id: draft.id });
    else if (existingIds.includes(draft.id)) errors.id = msg("endpoint.validation.idDuplicate", { id: draft.id });
  }
  if ([...draft.displayName].length > 64) errors.displayName = msg("endpoint.validation.displayNameTooLong");
  if (!draft.baseUrl) {
    errors.baseUrl = msg("endpoint.validation.baseUrlEmpty");
  } else {
    const m = /^(https?):\/\/([^/?#]*)([^?#]*)$/i.exec(draft.baseUrl);
    if (!m || !m[2]) errors.baseUrl = msg("endpoint.validation.baseUrlInvalid");
    else if (m[2].includes("@")) errors.baseUrl = msg("endpoint.validation.baseUrlCredentials");
    else if (m[1].toLowerCase() === "http" && !isLoopbackHost(m[2]) && draft.baseUrl !== originalBaseUrl)
      errors.baseUrl = msg("endpoint.validation.baseUrlInsecureHttp");
  }
  for (const tier of TIERS) {
    const v = draft.models[tier.key];
    if (v && !MODEL_RE.test(v)) errors[`model.${tier.key}`] = msg("endpoint.validation.modelSpaces");
  }
  if (draft.keySource === "env") {
    if (!draft.keyEnv) errors.keyEnv = msg("endpoint.validation.keyEnvEmpty");
    else if (!ENV_RE.test(draft.keyEnv)) errors.keyEnv = msg("endpoint.validation.keyEnvInvalid");
  }
  return { ok: Object.keys(errors).length === 0, draft, errors };
}

// --- argv ------------------------------------------------------------------

// argv for `endpoint create`. A stored key is never passed: the Account is
// created without one and the set-key terminal stores it afterwards.
export function endpointCreateArgs(draft, harness = DEFAULT_HARNESS) {
  const d = trimDraft(draft);
  const args = ["endpoint", "create", "--harness", harness || DEFAULT_HARNESS, d.id, "--base-url", d.baseUrl];
  if (d.displayName) args.push("--name", d.displayName);
  for (const tier of TIERS) {
    if (d.models[tier.key]) args.push(tier.flag, d.models[tier.key]);
  }
  if (d.effort) args.push("--effort", d.effort);
  if (d.keySource === "env") args.push("--key-env", d.keyEnv);
  args.push("--json");
  return args;
}

// argv for `endpoint edit`, carrying only what changed from `original`
// (an empty value clears a model or the effort). Switching to a stored key
// is not an edit: it happens when the set-key terminal stores the key.
export function endpointEditArgs(draft, original, harness = DEFAULT_HARNESS) {
  const d = trimDraft(draft);
  const o = trimDraft(original);
  const args = ["endpoint", "edit", "--harness", harness || DEFAULT_HARNESS, o.id || d.id];
  if (d.displayName !== o.displayName) args.push("--name", d.displayName || o.id || d.id);
  if (d.baseUrl !== o.baseUrl) args.push("--base-url", d.baseUrl);
  for (const tier of TIERS) {
    if (d.models[tier.key] !== o.models[tier.key]) args.push(tier.flag, d.models[tier.key]);
  }
  if (d.effort !== o.effort) args.push("--effort", d.effort);
  if (d.keySource === "env" && (o.keySource !== "env" || d.keyEnv !== o.keyEnv)) args.push("--key-env", d.keyEnv);
  args.push("--json");
  return args;
}

export function endpointEditHasChanges(draft, original) {
  return endpointEditArgs(draft, original).length > 6;
}

// --- create / edit mutation ------------------------------------------------

// Creates (mode "create") or edits an API Endpoint Account from a form draft.
// Returns { ok, errors } for field errors without calling the CLI. When the
// resulting Account needs a stored key (new stored-key Account, or switching
// from an environment variable to a stored key), calls `onNeedsSetKey(id)` so
// Terminal Flows opens the echo-off Set-key Terminal watcher.
export async function saveEndpoint({
  mode,
  draft,
  original = null,
  harness = DEFAULT_HARNESS,
  existingIds = [],
  runCliMutation,
  onNeedsSetKey = null,
  onProgress = null,
}) {
  const check = validateEndpointDraft(draft, {
    mode,
    existingIds: mode === "create" ? existingIds : [],
    originalBaseUrl: original?.baseUrl ?? "",
  });
  if (!check.ok) return { ok: false, errors: check.errors };
  if (mode !== "create" && original && !endpointEditHasChanges(check.draft, original)) {
    return { ok: true, unchanged: true, errors: {} };
  }
  const args =
    mode === "create"
      ? endpointCreateArgs(check.draft, harness)
      : endpointEditArgs(check.draft, original ?? check.draft, harness);
  const parsed = await runCliMutation(
    "endpoint",
    args,
    parseEndpointOutcome,
    (p) => ({
      level: "success",
      text: p.result.created
        ? msg("notice.endpointCreated", { account: p.result.account })
        : msg("notice.endpointSaved", { account: p.result.account }),
    }),
    { onProgress },
  );
  if (!parsed.ok) return { ok: false, errors: {}, error: parsed.error };
  const ep = parsed.result.endpoint;
  const wantsStored = check.draft.keySource === "stored";
  if (wantsStored && ep && ((ep.keySource === "stored" && ep.keyState !== "stored") || ep.keySource === "env")) {
    onNeedsSetKey?.(parsed.result.account);
  }
  return { ok: true, errors: {}, result: parsed.result };
}

// --- card ------------------------------------------------------------------

function keyLine(ep, tr = DEFAULT_TR) {
  if (ep.keySource === "env") return tr("endpoint.keyFromEnv", { env: ep.keyEnv });
  if (ep.keyState === "stored") return ep.keyStore === "keychain" ? tr("endpoint.keyInKeychain") : tr("endpoint.keyStored");
  return tr("endpoint.noKeyYet");
}

function modelsLine(ep, tr = DEFAULT_TR) {
  const main = ep.models.main;
  const mapped = TIERS.filter((t) => t.key !== "main" && ep.models[t.key]).length;
  const parts = [];
  if (main) parts.push(main);
  if (mapped > 0) parts.push(tr.count("endpoint.tiersMapped", mapped));
  if (ep.effort) parts.push(tr("endpoint.effortValue", { effort: ep.effort }));
  return parts.join(" · ") || tr("endpoint.defaultModels");
}

// Projects an API Endpoint Account onto the shared card shape, plus an
// `endpoint` block and the `edit` / `setKey` actions.
export function projectEndpointCard(
  account,
  { activeAccount = "default", armedRemoveId = null, settingKeyAccountId = null, now = 0, tr = DEFAULT_TR } = {},
) {
  const ep = account.endpoint ?? sanitizeEndpoint({});
  const base = projectCardBase(account, {
    kind: KIND_API_ENDPOINT,
    activeAccount,
    armedRemoveId,
    status: "needs_key",
    now,
    tr,
  });
  const { caps, isActive, liveSessionCount } = base;
  const ready = account.status === "ready";
  const needsKey = ep.keySource === "stored" && ep.keyState !== "stored";
  const settingKey = settingKeyAccountId === account.id;
  const canSetDefault = !isActive && Boolean(caps.canSetDefault) && ready;
  const host = endpointHost(ep.baseUrl);

  return {
    ...base.fields,
    isSignedIn: ready,
    surface: ready ? "raised" : "surface",
    email: "",
    org: "",
    plan: "",
    metaText: formatCardMeta({ kind: KIND_API_ENDPOINT, liveSessionCount }, tr),
    identitySubtitle: ep.displayName && ep.displayName !== account.id ? `${ep.displayName} · ${host}` : host,
    syncState: account.syncState || "",
    showQuotaBars: false,
    quota: { status: "unsupported", windows: [], subtitle: null, omitBars: true, isError: false, dimmed: false, showSignIn: false, showRetry: false },
    endpoint: {
      ...ep,
      host,
      keyLine: keyLine(ep, tr),
      modelsLine: modelsLine(ep, tr),
      needsKey,
    },
    actions: {
      setDefault: { visible: canSetDefault, primary: canSetDefault && !needsKey },
      signIn: { visible: false, primary: false, pending: false, label: "" },
      setKey: {
        visible: ep.keySource === "stored",
        primary: needsKey,
        pending: settingKey,
        label: settingKey ? tr("action.waitingForKey") : needsKey ? tr("action.setKey") : tr("action.replaceKey"),
      },
      edit: { visible: true },
      newTab: { visible: Boolean(caps.canLaunchTab) && ready },
      sync: { visible: Boolean(caps.canSync) },
      remove: removeAction(base, tr("endpoint.removeConfirm"), tr),
    },
  };
}
