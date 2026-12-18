// Unit tests for pure GPUI-free view helpers (`core/view-helpers.js`).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PANEL_KEY_CONTEXT,
  POPUP_KEY_CONTEXT,
  PANEL_ACTIONS,
  PROFILE_INPUT_KEY_CONTEXT,
  PROFILE_INPUT_ACTIONS,
  panelKeyBindings,
  profileInputKeyBindings,
  hexAlpha,
  resolveSurfacePadding,
  formatBusyLabel,
  formatContextLine,
  formatFooterStatus,
  formatMachineOption,
} from "../mods/account-manager/core/view-helpers.js";

test("hexAlpha scales alpha on 3-, 4-, 6-, and 8-digit hex tokens and preserves existing alpha", () => {
  assert.equal(hexAlpha("#3b82f6", "1f"), "#3b82f61f");
  assert.equal(hexAlpha("#fff", "80"), "#ffffff80");
  // Existing 50% alpha (~0x80) scaled by 50% (~0x80) -> ~0x40.
  assert.equal(hexAlpha("#ffffff80", "80"), "#ffffff40");
  assert.equal(hexAlpha("#fff8", "80"), "#ffffff44");
  assert.equal(hexAlpha("not-a-color", "22"), "not-a-color");
  assert.equal(hexAlpha(null, "22"), null);
});

test("profileInputKeyBindings binds Escape to the input-scoped cancel action", () => {
  const bindings = profileInputKeyBindings();
  assert.deepEqual(bindings, [
    {
      keystroke: "escape",
      action: PROFILE_INPUT_ACTIONS.escape,
      context: PROFILE_INPUT_KEY_CONTEXT,
    },
  ]);
});

test("panelKeyBindings binds Escape across panel root, floating popups, and profile input contexts", () => {
  const bindings = panelKeyBindings();
  assert.deepEqual(bindings, [
    {
      keystroke: "escape",
      action: PANEL_ACTIONS.escape,
      context: PANEL_KEY_CONTEXT,
    },
    {
      keystroke: "escape",
      action: PANEL_ACTIONS.escapePopup,
      context: POPUP_KEY_CONTEXT,
    },
    {
      keystroke: "escape",
      action: PROFILE_INPUT_ACTIONS.escape,
      context: PROFILE_INPUT_KEY_CONTEXT,
    },
  ]);
});

test("surface padding adapts between 320px docked panel (12px) and 560px dialog (16px)", () => {
  assert.equal(resolveSurfacePadding(false), 12);
  assert.equal(resolveSurfacePadding(true), 16);
});

test("formatters produce concise Variant A copy for header busy, context line, card meta, machines, and footer", () => {
  assert.equal(formatBusyLabel("status"), "Checking…");
  assert.equal(formatBusyLabel("quota"), "Checking…");
  assert.equal(formatBusyLabel("create"), "Creating…");
  assert.equal(formatBusyLabel("sync"), "Syncing…");
  assert.equal(formatBusyLabel("use"), "Switching…");
  assert.equal(formatBusyLabel("remove"), "Removing…");
  assert.equal(formatBusyLabel("shim"), "Updating…");
  assert.equal(formatBusyLabel(null), "");

  assert.equal(
    formatContextLine({ activeHarness: { displayName: "Claude Code", accountCount: 1 } }),
    "Claude Code · 1 account",
  );
  assert.equal(
    formatContextLine({ activeHarness: { displayName: "Claude Code", accountCount: 3 } }),
    "Claude Code · 3 accounts",
  );
  assert.equal(formatContextLine({ activeHarness: null }), "");

  assert.equal(
    formatFooterStatus({ lastQuotaAge: "2m ago", settings: { autoQuota: true } }),
    "Quota updated 2m ago · Auto on",
  );
  assert.equal(
    formatFooterStatus({ lastQuotaAge: "", settings: { autoQuota: false } }),
    "Quota not fetched yet · Auto off",
  );

  assert.deepEqual(
    formatMachineOption({ key: "local", machine: null, label: "Local", layout: "ready" }),
    { key: "local", machine: null, label: "Local", statusText: "", isLoading: false, isOffline: false },
  );
  assert.deepEqual(
    formatMachineOption({ key: "vps", machine: "vps", label: "vps", layout: "loading" }),
    { key: "vps", machine: "vps", label: "vps", statusText: "Loading…", isLoading: true, isOffline: false },
  );
  assert.deepEqual(
    formatMachineOption({ key: "box", machine: "box", label: "box", layout: "unavailable" }),
    { key: "box", machine: "box", label: "box", statusText: "Offline", isLoading: false, isOffline: true },
  );
});
