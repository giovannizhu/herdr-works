// API Endpoint Accounts in the mod: status sanitizing, form validation parity
// with Managed Profiles, CLI argv, card projection (uniform metaText), and the
// Panel Session create / edit / set-key flow, fed with recorded
// `herdr-accounts --json` fixtures.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  sanitizeEndpoint,
  emptyEndpointDraft,
  draftFromAccount,
  validateEndpointDraft,
  endpointCreateArgs,
  endpointEditArgs,
  endpointEditHasChanges,
  projectEndpointCard,
} from "../mods/account-manager/core/endpoint.js";
import {
  DEFAULT_HARNESS,
  RESERVED_PROFILE_NAMES,
  validateProfileName,
  parseStatusOutcome,
  parseEndpointOutcome,
  EXIT_CODES,
} from "../mods/account-manager/core/contract.js";
import { planEndpointKeyLaunch } from "../mods/account-manager/core/terminal-flows.js";
import { TERMINAL_POLL_MS, TERMINAL_TIMEOUT_MS } from "../mods/account-manager/core/panel-session.js";
import { formatBusyLabel } from "../mods/account-manager/core/view-helpers.js";
import { localizeMessage } from "../mods/account-manager/core/i18n.js";
import { createPanelSessionHarness, fixtureJson, okJson, ran } from "./helpers/panel-session-harness.js";

const en = (value) => localizeMessage("en", value);

function statusAccounts() {
  const parsed = parseStatusOutcome(ran("status-endpoints"));
  assert.equal(parsed.ok, true);
  return parsed.status.harnesses.claude.accounts;
}

test("status keeps only the key-free endpoint fields of API Endpoint Accounts", () => {
  const accounts = statusAccounts();
  const relay = accounts.find((a) => a.id === "relay");
  assert.equal(relay.kind, "api-endpoint");
  assert.deepEqual(relay.endpoint.models, {
    main: "relay/main-x",
    opus: "relay/opus-x",
    sonnet: "",
    haiku: "relay/haiku-x",
    fable: "",
    subagent: "",
  });
  assert.equal(relay.endpoint.keySource, "env");
  assert.equal(relay.endpoint.keyEnv, "RELAY_KEY");
  assert.equal(accounts.find((a) => a.id === "default").endpoint, undefined);

  // Anything not on the whitelist is dropped, whatever a CLI might send.
  const ep = sanitizeEndpoint({ baseUrl: "https://x.example", key: "sk-SENTINEL", token: "t", keyState: "stored" });
  assert.equal(JSON.stringify(ep).includes("SENTINEL"), false);
  assert.equal("key" in ep || "token" in ep, false);
});

test("the endpoint form validates id, URL, models, and the key variable name", () => {
  const draft = { ...emptyEndpointDraft(), id: "default", baseUrl: "ftp://x", keySource: "env", keyEnv: "1BAD" };
  draft.models = { ...draft.models, opus: "has space" };
  const res = validateEndpointDraft(draft, { mode: "create" });
  assert.equal(res.ok, false);
  assert.deepEqual(Object.keys(res.errors).sort(), ["baseUrl", "id", "keyEnv", "model.opus"]);

  assert.equal(en(validateEndpointDraft({ ...emptyEndpointDraft(), id: "relay", baseUrl: "https://a@b.example" }).errors.baseUrl),
    "Leave credentials out of the URL; use the key setting.");
  assert.match(en(validateEndpointDraft({ ...emptyEndpointDraft(), id: "relay", baseUrl: "https://b.example" }, { existingIds: ["relay"] }).errors.id),
    /already exists/);

  const ok = validateEndpointDraft({ ...emptyEndpointDraft(), id: " relay ", baseUrl: " https://relay.example.com/v1 " });
  assert.equal(ok.ok, true);
  assert.equal(ok.draft.id, "relay");
  assert.equal(ok.draft.baseUrl, "https://relay.example.com/v1");
  // Plain http would send the key unencrypted: only this Machine qualifies (review C2).
  const plain = (baseUrl, opts) => validateEndpointDraft({ ...emptyEndpointDraft(), id: "relay", baseUrl }, opts).errors.baseUrl;
  assert.match(en(plain("http://relay.example.com")), /unencrypted/);
  for (const local of ["http://localhost:8080", "http://127.0.0.1:8080/v1", "http://[::1]:8080"]) assert.equal(plain(local), undefined, local);
  // An Account already on plain http (opted in from the command line) keeps it on edit.
  assert.equal(plain("http://relay.example.com", { mode: "edit", originalBaseUrl: "http://relay.example.com" }), undefined);
  // Edit mode does not re-validate the fixed id.
  assert.equal(validateEndpointDraft({ ...emptyEndpointDraft(), baseUrl: "https://b.example" }, { mode: "edit" }).ok, true);
});

test("endpoint Account name validation stays in parity with Managed Profile rules from contract.js", async () => {
  const samples = [
    "",
    "   ",
    "-bad",
    "has space",
    "a".repeat(65),
    "a".repeat(64),
    "valid_name-1",
    ...RESERVED_PROFILE_NAMES,
    ...[...RESERVED_PROFILE_NAMES].map((r) => r.toUpperCase()),
  ];
  for (const id of samples) {
    const profileOk = validateProfileName(id).ok;
    const ep = validateEndpointDraft({ ...emptyEndpointDraft(), id, baseUrl: "https://relay.example.com" }, { mode: "create" });
    assert.equal(ep.ok, profileOk, `validation parity mismatch for id=${JSON.stringify(id)}`);
  }

  // Also verify through the Panel Session seam that reserved and invalid names
  // are rejected identically without reaching the CLI executable.
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") return ran("status-endpoints");
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  await h.session.start();
  for (const reserved of ["Default", "SELECTED", "bin", "-leading-dash"]) {
    const res = await h.session.saveEndpoint("create", {
      ...emptyEndpointDraft(),
      id: reserved,
      baseUrl: "https://relay.example.com",
    });
    assert.equal(res.ok, false, `${reserved} rejected through Panel Session`);
    assert.ok(res.errors.id, `${reserved} reports id error`);
  }
  assert.equal(h.execCalls.some((c) => c.args[0] === "endpoint"), false);
  h.session.close();
});

test("create argv never carries a key; edit argv carries only changed fields and uses DEFAULT_HARNESS", () => {
  const draft = emptyEndpointDraft();
  Object.assign(draft, { id: "relay", displayName: "Relay", baseUrl: "https://relay.example.com", effort: "high" });
  draft.models = { ...draft.models, opus: "relay/opus-x" };
  assert.deepEqual(endpointCreateArgs(draft), [
    "endpoint", "create", "--harness", DEFAULT_HARNESS, "relay", "--base-url", "https://relay.example.com",
    "--name", "Relay", "--opus", "relay/opus-x", "--effort", "high", "--json",
  ]);
  assert.deepEqual(endpointCreateArgs({ ...draft, keySource: "env", keyEnv: "RELAY_KEY" }).slice(-3), ["--key-env", "RELAY_KEY", "--json"]);

  const relay = statusAccounts().find((a) => a.id === "relay");
  const original = draftFromAccount(relay);
  assert.equal(original.displayName, "Relay Pro");
  assert.equal(endpointEditHasChanges(original, original), false);
  const edited = { ...original, models: { ...original.models, opus: "", sonnet: "relay/sonnet-y" }, effort: "" };
  assert.deepEqual(endpointEditArgs(edited, original), [
    "endpoint", "edit", "--harness", DEFAULT_HARNESS, "relay", "--opus", "", "--sonnet", "relay/sonnet-y", "--effort", "", "--json",
  ]);
  assert.deepEqual(endpointEditArgs({ ...original, keyEnv: "OTHER_KEY" }, original).slice(5), ["--key-env", "OTHER_KEY", "--json"]);
  // Switching to a stored key is done by the set-key terminal, not by edit.
  assert.equal(endpointEditHasChanges({ ...original, keySource: "stored" }, original), false);
});

test("endpoint cards promote Set key… until a key is stored, then Set Default, with uniform API metaText", () => {
  const accounts = statusAccounts();
  const pending = projectEndpointCard(accounts.find((a) => a.id === "pending"));
  assert.equal(pending.actions.setKey.visible, true);
  assert.equal(pending.actions.setKey.primary, true);
  assert.equal(pending.actions.setKey.label, "Set key…");
  assert.equal(pending.actions.setDefault.visible, false);
  assert.equal(pending.actions.newTab.visible, false);
  assert.equal(pending.endpoint.keyLine, "No key yet");
  assert.equal(pending.surface, "surface");
  assert.equal(pending.metaText, "API · 0 live");

  const stored = projectEndpointCard(accounts.find((a) => a.id === "stored"));
  assert.equal(stored.actions.setKey.label, "Replace key…");
  assert.equal(stored.actions.setDefault.primary, true);
  assert.equal(stored.endpoint.keyLine, "Key stored");
  assert.equal(stored.identitySubtitle, "gateway.example.net");

  const relay = projectEndpointCard(accounts.find((a) => a.id === "relay"), { activeAccount: "relay" });
  assert.equal(relay.actions.setKey.visible, false);
  assert.equal(relay.actions.setDefault.visible, false, "already active");
  assert.equal(relay.isActive, true);
  assert.equal(relay.endpoint.keyLine, "Key from $RELAY_KEY");
  assert.equal(relay.endpoint.modelsLine, "relay/main-x · 2 tiers mapped · high effort");
  assert.equal(relay.identitySubtitle, "Relay Pro · relay.example.com");
  assert.equal(relay.metaText, "API · 0 live");
  assert.match(relay.actions.remove.confirmCopy, /stored key will be deleted/);
  assert.equal(formatBusyLabel("endpoint"), "Saving…");
});

test("the set-key terminal runs endpoint set-key and the key-unavailable exit code is known", () => {
  const plan = planEndpointKeyLaunch({
    accountId: "pending",
    spaces: [{ id: "s1", folder: "/Users/dev/app", machine: null, active: true }],
    focused: { space: "s1" },
  });
  assert.equal(plan.command, "tab.new");
  assert.equal(plan.args.name, "Set key · pending");
  assert.deepEqual(plan.args.argv, ["herdr-accounts", "endpoint", "set-key", "--harness", "claude", "pending"]);
  assert.equal(EXIT_CODES.KEY_UNAVAILABLE, 10);

  const parsed = parseEndpointOutcome(ran("endpoint-create-pending"));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.result.account, "pending");
  assert.equal(parsed.result.endpoint.keyState, "missing");
  const failed = parseEndpointOutcome({
    code: 2,
    stdout: JSON.stringify({ schemaVersion: 1, error: { code: "invalid_base_url", message: "base URL must be an http(s) URL with a host", exitCode: 2 } }),
    stderr: "",
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, "invalid_base_url");
});

function statusWithPendingKey(state) {
  const doc = fixtureJson("status-endpoints");
  if (state === null) {
    doc.harnesses.claude.accounts = doc.harnesses.claude.accounts.filter((a) => a.id !== "pending");
    return okJson(doc);
  }
  const pending = doc.harnesses.claude.accounts.find((a) => a.id === "pending");
  pending.endpoint.keyState = state;
  pending.status = state === "stored" ? "ready" : "needs_key";
  return okJson(doc);
}

test("creating a stored-key endpoint opens the set-key terminal and watches until the key is stored", async () => {
  let keyState = null; // not created yet
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") return statusWithPendingKey(keyState);
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      if (args[0] === "endpoint") {
        keyState = "missing";
        return ran("endpoint-create-pending");
      }
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session } = h;
  await session.start();

  const draft = { ...emptyEndpointDraft(), id: "pending", baseUrl: "https://gateway.example.net" };
  const res = await session.saveEndpoint("create", draft);
  assert.equal(res.ok, true);
  const createCall = h.execCalls.find((c) => c.args[0] === "endpoint");
  assert.deepEqual(createCall.args, ["endpoint", "create", "--harness", "claude", "pending", "--base-url", "https://gateway.example.net", "--json"]);
  assert.equal(h.runCalls.length, 1);
  assert.deepEqual(h.runCalls[0].args.argv.slice(1), ["endpoint", "set-key", "--harness", "claude", "pending"]);
  const card = () => session.getSnapshot().cards.find((c) => c.id === "pending");
  assert.equal(card().actions.setKey.pending, true);
  assert.equal(card().metaText, "API · 0 live");

  // Still missing: keeps waiting.
  h.advance(TERMINAL_POLL_MS);
  await session.tick();
  assert.equal(card().actions.setKey.pending, true);

  // The user typed the key in the terminal.
  keyState = "stored";
  h.advance(TERMINAL_POLL_MS);
  await session.tick();
  assert.equal(card().actions.setKey.pending, false);
  assert.equal(card().status, "ready");
  assert.equal(en(session.getSnapshot().notice.text), "Stored the key for pending.");

  // A watcher that never sees a key gives up after the timeout.
  keyState = "missing";
  await session.refreshStatus();
  session.startSetEndpointKey("pending");
  h.advance(TERMINAL_TIMEOUT_MS);
  await session.tick();
  assert.equal(card().actions.setKey.pending, false);
  session.close();
});

test("invalid drafts never reach the executable, and edits send only changes", async () => {
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") return ran("status-endpoints");
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      if (args[0] === "endpoint") return ran("endpoint-create-pending");
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session } = h;
  await session.start();

  const bad = await session.saveEndpoint("create", { ...emptyEndpointDraft(), id: "relay", baseUrl: "https://x.example" });
  assert.equal(bad.ok, false);
  assert.match(en(bad.errors.id), /already exists/);
  assert.equal(h.execCalls.some((c) => c.args[0] === "endpoint"), false);

  const relayCard = session.getSnapshot().cards.find((c) => c.id === "relay");
  const original = draftFromAccount(relayCard);
  const res = await session.saveEndpoint("edit", { ...original, effort: "max" }, original);
  assert.equal(res.ok, true);
  assert.deepEqual(h.execCalls.find((c) => c.args[0] === "endpoint").args,
    ["endpoint", "edit", "--harness", "claude", "relay", "--effort", "max", "--json"]);
  assert.equal(h.runCalls.length, 0, "an env-key endpoint needs no set-key terminal");
  session.close();
});

test("the form session fills inputs for edit, carries toggles, keeps errors, and closes on save", async () => {
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") return ran("status-endpoints");
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      if (args[0] === "endpoint") return ran("endpoint-create-pending");
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session, cx, handles } = h;
  await session.start();

  const relay = session.getSnapshot().cards.find((c) => c.id === "relay");
  session.openEndpointForm("edit", relay, cx);
  assert.equal(handles.endpointInputs.displayName.value(), "Relay Pro");
  assert.equal(handles.endpointInputs["model.opus"].value(), "relay/opus-x");
  assert.equal(handles.endpointInputs.keyEnv.value(), "RELAY_KEY");
  let st = session.getSnapshot().ui.endpointForm;
  assert.equal(st.anchorId, "am-endpoint-edit-relay");
  assert.equal(st.effort, "high");
  assert.equal(st.keySource, "env");

  session.setEndpointEffort("max", cx);
  session.setEndpointEffort("bogus", cx);
  handles.endpointInputs.baseUrl.set_value("");
  session.submitEndpointForm(cx);
  await h.drain();
  assert.equal(h.execCalls.some((c) => c.args[0] === "endpoint"), false, "validation error blocks CLI call");
  assert.match(en(session.getSnapshot().ui.endpointForm.errors.baseUrl), /base URL/i);

  handles.endpointInputs.baseUrl.set_value("https://relay.example.com/anthropic");
  session.submitEndpointForm(cx);
  await h.drain();
  assert.equal(session.getSnapshot().ui.endpointForm.open, false);
  const editCall = h.execCalls.find((c) => c.args[0] === "endpoint");
  assert.deepEqual(editCall.args, ["endpoint", "edit", "--harness", "claude", "relay", "--effort", "max", "--json"]);

  // Create starts blank with a stored key.
  session.openEndpointForm("create", null, cx);
  assert.equal(handles.endpointInputs.displayName.value(), "");
  st = session.getSnapshot().ui.endpointForm;
  assert.equal(st.anchorId, "am-endpoint-new");
  assert.equal(st.keySource, "stored");
  session.close();
});
