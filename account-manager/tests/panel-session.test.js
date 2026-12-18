// Behavioral tests across the unified Panel Session seam (`core/panel-session.js`).
// Verifies cold-start safety, check-safety, visibility-aware polling, nextCommand
// dispatch, the authoritative 5-step Escape stack, unified capture-dismiss across
// floating surfaces, copy feedback, 3.5s Remove? auto-disarm, unified 3s fast-poll
// reconciliation for both Sign-in Terminal and Set-key Terminal (direct and post-create),
// unified async progress notifications, endpoint form lifecycle, and bounded close().

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONFIRM_REMOVE_MS,
  TERMINAL_POLL_MS,
  TERMINAL_TIMEOUT_MS,
  FAST_POLL_MS,
  COPY_FEEDBACK_MS,
} from "../mods/account-manager/core/panel-session.js";
import { createTranslator } from "../mods/account-manager/core/i18n.js";
import {
  createPanelSessionHarness,
  fixtureJson,
  okJson,
  ran,
} from "./helpers/panel-session-harness.js";

test("startLiveRuntime bails during checking() and cold-start (window === null), then starts once when window attaches", async () => {
  const h = createPanelSessionHarness({ checking: true, window: null });
  const { session, cx } = h;

  assert.equal(session.startLiveRuntime(cx), false);
  assert.equal(session.isLiveRuntimeStarted(), false);
  assert.equal(cx.tasks.length, 0);
  assert.equal(cx.everyTimers.length, 0);

  // Cold start: checking() is false, window() is still null during init().
  h.setChecking(false);
  assert.equal(session.startLiveRuntime(cx), false);
  assert.equal(cx.tasks.length, 0);

  // Window attaches before first render().
  h.setWindow({ visible: true, active: true, platform: "macos" });
  assert.equal(session.startLiveRuntime(cx), true);
  assert.equal(session.isLiveRuntimeStarted(), true);
  assert.equal(cx.everyTimers.length, 1);

  // Idempotent on subsequent renders.
  assert.equal(session.startLiveRuntime(cx), false);
  assert.equal(cx.everyTimers.length, 1);

  await cx.tasks[0].promise;
  const snap = session.getSnapshot();
  assert.equal(snap.cards.length, 3);
  assert.equal(snap.ui.liveRuntimeStarted, true);
  assert.equal(snap.ui.closed, false);
  session.close();
  assert.equal(session.isClosed(), true);
  assert.equal(session.getSnapshot().ui.closed, true);
});

test("nextCommand dispatches refresh and routing commands and ignores unlisted commands", async () => {
  const h = createPanelSessionHarness();
  const { session, cx } = h;
  session.startLiveRuntime(cx);
  await cx.tasks[0].promise;

  assert.equal(session.getSnapshot().tab, "accounts");
  h.cmdQueue.push("routing");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(session.getSnapshot().tab, "routing");

  const execsBefore = h.execCalls.length;
  h.cmdQueue.push("refresh");
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(h.execCalls.length > execsBefore, "refresh command triggers refreshAll()");

  h.cmdQueue.push("accounts");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(session.getSnapshot().tab, "routing", "unlisted command aliases are ignored");

  session.close();
});

test("Escape enforces the authoritative 5-step priority order from one owner", async () => {
  const h = createPanelSessionHarness({
    props: { overlay: "dialog-42" },
    exec: (_cmd, args) => {
      if (args[0] === "status") return ran("status-magpie-links");
      if (args[0] === "quota") return ran("quota-single-ok");
      if (args[0] === "link") return ran("link-models-capabilities");
      return { code: 0, stdout: "{}", stderr: "" };
    },
  });
  const { session, cx, handles } = h;
  await session.start();

  // Open ALL 5 Escape layers at once!
  handles.profileInput.set_value("work");
  session.setProfileInputFocused(true, cx);
  session.openEndpointForm("create", null, cx);
  session.openLinkEditor("magpie-alpha", cx);
  await h.drain();
  // Re-open machine menu so every layer is simultaneously active.
  session.toggleMachineMenu(cx);

  assert.equal(session.getSnapshot().ui.endpointForm.open, true);
  assert.equal(session.getSnapshot().magpie.editor?.accountId, "magpie-alpha");
  assert.equal(session.getSnapshot().ui.profileInputFocused, true);
  assert.equal(session.getSnapshot().ui.machineMenuOpen, true);

  // Step 1: API Endpoint form closes first and restores rootFocus.
  const rootBeforeS1 = handles.rootFocus.focusedCount;
  const s1 = session.handleEscape(cx);
  assert.deepEqual(s1, { kind: "close_endpoint_form", stopPropagation: true });
  assert.equal(session.getSnapshot().ui.endpointForm.open, false);
  assert.equal(session.getSnapshot().magpie.editor?.accountId, "magpie-alpha");
  assert.equal(handles.rootFocus.focusedCount, rootBeforeS1 + 1);
  assert.deepEqual(h.closedOverlays, []);

  // Step 2: Link Override editor closes second — even while profile input is focused!
  const rootBeforeS2 = handles.rootFocus.focusedCount;
  const s2 = session.handleEscape(cx);
  assert.deepEqual(s2, { kind: "close_link_editor", stopPropagation: true });
  assert.equal(session.getSnapshot().magpie.editor, null);
  assert.equal(handles.rootFocus.focusedCount, rootBeforeS2 + 1);
  assert.equal(session.getSnapshot().ui.profileInputFocused, true);
  assert.deepEqual(h.closedOverlays, []);

  // Step 3: Profile input clears and blurs third.
  const rootBeforeS3 = handles.rootFocus.focusedCount;
  const s3 = session.handleEscape(cx);
  assert.deepEqual(s3, { kind: "blur_input", stopPropagation: true });
  assert.equal(handles.profileInput.value(), "");
  assert.equal(handles.profileInput.blurredCount, 1);
  assert.equal(session.getSnapshot().ui.profileInputFocused, false);
  assert.equal(handles.rootFocus.focusedCount, rootBeforeS3 + 1);
  assert.equal(session.getSnapshot().ui.machineMenuOpen, true);
  assert.deepEqual(h.closedOverlays, []);

  // Step 4: Machine Selector menu closes fourth.
  const rootBeforeS4 = handles.rootFocus.focusedCount;
  const s4 = session.handleEscape(cx);
  assert.deepEqual(s4, { kind: "close_machine_menu", stopPropagation: true });
  assert.equal(session.getSnapshot().ui.machineMenuOpen, false);
  assert.equal(handles.rootFocus.focusedCount, rootBeforeS4 + 1);
  assert.deepEqual(h.closedOverlays, []);

  // Step 5: Overlay dialog closes fifth.
  const s5 = session.handleEscape(cx);
  assert.deepEqual(s5, { kind: "close_overlay", overlayId: "dialog-42", stopPropagation: true });
  assert.deepEqual(h.closedOverlays, ["dialog-42"]);
  assert.equal(cx.stopCount, 5);

  session.close();
});

test("Escape in docked panel or embedded Arbor Settings never closes an overlay", () => {
  const docked = createPanelSessionHarness({ props: {} });
  assert.deepEqual(docked.session.handleEscape(docked.cx), { kind: "none", stopPropagation: false });
  assert.equal(docked.cx.stopCount, 0);
  assert.deepEqual(docked.closedOverlays, []);

  const embedded = createPanelSessionHarness({ props: { embedded: true, overlay: "arbor-settings" } });
  assert.deepEqual(embedded.session.handleEscape(embedded.cx), { kind: "none", stopPropagation: false });
  assert.deepEqual(embedded.closedOverlays, []);
});

test("dialog open and floating surfaces move focus onto Escape-intercepting handles without stealing focus in docked or embedded modes", async () => {
  // 1. Standalone dialog focuses rootFocus on startLiveRuntime.
  const dialog = createPanelSessionHarness({
    props: { overlay: "dialog-focus" },
    nextCommand: null,
    exec: (_cmd, args) => {
      if (args[0] === "status") return ran("status-magpie-links");
      if (args[0] === "quota") return ran("quota-single-ok");
      if (args[0] === "link") return ran("link-models-capabilities");
      return { code: 0, stdout: "{}", stderr: "" };
    },
  });
  dialog.session.startLiveRuntime(dialog.cx);
  assert.equal(dialog.handles.rootFocus.focusedCount, 1, "dialog open focuses rootFocus immediately");
  await dialog.drain();

  // Docked panel & embedded Arbor Settings do NOT steal focus on startLiveRuntime.
  const docked = createPanelSessionHarness({ props: {}, nextCommand: null });
  docked.session.startLiveRuntime(docked.cx);
  assert.equal(docked.handles.rootFocus.focusedCount, 0, "docked panel must not steal focus on startup");
  docked.session.close();

  const embedded = createPanelSessionHarness({ props: { embedded: true, overlay: "arbor-settings" }, nextCommand: null });
  embedded.session.startLiveRuntime(embedded.cx);
  assert.equal(embedded.handles.rootFocus.focusedCount, 0, "embedded Arbor Settings must not steal focus on startup");

  // Embedded mode: opening Machine Selector focuses rootFocus; first Escape closes only menu,
  // second Escape still never closes the host Arbor Settings dialog.
  embedded.session.toggleMachineMenu(embedded.cx);
  assert.equal(embedded.handles.rootFocus.focusedCount, 1);
  assert.deepEqual(embedded.session.handleEscape(embedded.cx), { kind: "close_machine_menu", stopPropagation: true });
  assert.deepEqual(embedded.session.handleEscape(embedded.cx), { kind: "none", stopPropagation: false });
  assert.deepEqual(embedded.closedOverlays, []);
  embedded.session.close();

  // 2. Opening Machine Selector focuses rootFocus; Escape closes menu, second Escape closes dialog.
  const rootBeforeMenu = dialog.handles.rootFocus.focusedCount;
  dialog.session.toggleMachineMenu(dialog.cx);
  assert.equal(dialog.handles.rootFocus.focusedCount, rootBeforeMenu + 1, "opening Machine Selector focuses rootFocus");
  // Capture-dismiss (outside click) must NOT yank focus back to rootFocus.
  dialog.session.closeMachineMenu(dialog.cx, { fromCapture: true });
  assert.equal(dialog.handles.rootFocus.focusedCount, rootBeforeMenu + 1, "capture-dismiss does not steal outside click focus");
  dialog.cx.afterTimers.findLast((t) => t.ms === 0).fire();

  dialog.session.toggleMachineMenu(dialog.cx);
  assert.equal(dialog.session.handleEscape(dialog.cx).kind, "close_machine_menu");
  assert.deepEqual(dialog.closedOverlays, [], "Escape with Machine Selector open keeps dialog open");

  // 3. Opening API Endpoint Form focuses first visible input (`id` in create, `displayName` in edit).
  dialog.session.openEndpointForm("create", null, dialog.cx);
  assert.equal(dialog.handles.endpointInputs.id.focusedCount, 1, "create form focuses id input");
  assert.equal(dialog.handles.endpointInputs.displayName.focusedCount, 0);
  assert.equal(dialog.session.handleEscape(dialog.cx).kind, "close_endpoint_form");
  assert.deepEqual(dialog.closedOverlays, [], "Escape with newly opened create form closes only form");

  // If the first input handle has no focus() method, openEndpointForm falls back to rootFocus.
  const savedIdFocus = dialog.handles.endpointInputs.id.focus;
  dialog.handles.endpointInputs.id.focus = undefined;
  const rootBeforeFallback = dialog.handles.rootFocus.focusedCount;
  dialog.session.openEndpointForm("create", null, dialog.cx);
  assert.equal(dialog.handles.rootFocus.focusedCount, rootBeforeFallback + 1, "falls back to rootFocus if input cannot focus");
  dialog.handles.endpointInputs.id.focus = savedIdFocus;
  assert.equal(dialog.session.handleEscape(dialog.cx).kind, "close_endpoint_form");

  const fakeCard = {
    id: "relay",
    endpoint: {
      displayName: "Relay",
      baseUrl: "https://gateway.example.com/v1",
      models: { main: "claude-sonnet-4-6" },
      effort: "high",
      keySource: "stored",
      keyEnv: "",
    },
  };
  dialog.session.openEndpointForm("edit", fakeCard, dialog.cx);
  assert.equal(dialog.handles.endpointInputs.displayName.focusedCount, 1, "edit form focuses displayName input");
  assert.equal(dialog.session.handleEscape(dialog.cx).kind, "close_endpoint_form");
  assert.deepEqual(dialog.closedOverlays, [], "Escape with newly opened edit form closes only form");

  // 4. Opening Link Override Editor focuses rootFocus; Escape closes editor, capture-dismiss does not steal focus.
  const rootBeforeLink = dialog.handles.rootFocus.focusedCount;
  dialog.session.openLinkEditor("magpie-alpha", dialog.cx);
  await dialog.drain();
  assert.equal(dialog.handles.rootFocus.focusedCount, rootBeforeLink + 1, "opening Link Editor focuses rootFocus");
  dialog.session.closeLinkEditor(dialog.cx, { fromCapture: true });
  assert.equal(dialog.handles.rootFocus.focusedCount, rootBeforeLink + 1, "capture-dismiss Link Editor does not steal focus");
  dialog.cx.afterTimers.findLast((t) => t.ms === 0).fire();

  dialog.session.openLinkEditor("magpie-alpha", dialog.cx);
  await dialog.drain();
  assert.equal(dialog.session.handleEscape(dialog.cx).kind, "close_link_editor");
  assert.deepEqual(dialog.closedOverlays, [], "Escape with Link Editor open closes only Link Editor");

  // 5. Final Escape with no floating surface open closes the standalone dialog.
  assert.deepEqual(dialog.session.handleEscape(dialog.cx), {
    kind: "close_overlay",
    overlayId: "dialog-focus",
    stopPropagation: true,
  });
  assert.deepEqual(dialog.closedOverlays, ["dialog-focus"]);
  dialog.session.close();
});

test("Link Override editor closes on tab/Harness/Machine switch and Endpoint form open, and hidden editors never swallow Escape", async () => {
  let dropAlphaLink = false;
  const h = createPanelSessionHarness({
    props: { overlay: "dialog-99" },
    machines: [
      { name: null, layout: "ready" },
      { name: "vps", layout: "ready" },
    ],
    exec: (_cmd, args, opts) => {
      if (args[0] === "status") {
        if (opts?.on === "vps") return ran("status-linux-remote");
        const doc = fixtureJson("status-multi-harness");
        const linkDoc = fixtureJson("status-magpie-links");
        doc.harnesses.claude.capabilities.magpieLinks = true;
        doc.harnesses.claude.magpie = linkDoc.harnesses.claude.magpie;
        const linkAccounts = linkDoc.harnesses.claude.accounts.filter(
          (a) => a.kind === "magpie-link" && (!dropAlphaLink || a.id !== "magpie-alpha"),
        );
        doc.harnesses.claude.accounts.push(...linkAccounts);
        return okJson(doc);
      }
      if (args[0] === "quota") return ran("quota-multi-harness");
      if (args[0] === "routing" && args[1] === "hook") return ran("hook-status-absent");
      if (args[0] === "link") return ran("link-models-capabilities");
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session, cx } = h;
  await session.start();

  // 1. Opening Endpoint form dismisses Link Override editor so Escape never hits a stale editor afterwards.
  session.openLinkEditor("magpie-alpha", cx);
  await h.drain();
  assert.equal(session.getSnapshot().magpie.editor?.accountId, "magpie-alpha");
  session.openEndpointForm("create", null, cx);
  assert.equal(session.getSnapshot().magpie.editor, null, "openEndpointForm closes Link Override editor");
  assert.equal(session.handleEscape(cx).kind, "close_endpoint_form");
  assert.equal(session.handleEscape(cx).kind, "close_overlay", "Escape falls through to overlay without hitting hidden editor");

  // 2. Switching to Routing tab closes Link Override editor so Escape closes overlay immediately.
  session.openLinkEditor("magpie-alpha", cx);
  await h.drain();
  assert.equal(session.getSnapshot().magpie.editor?.accountId, "magpie-alpha");
  await session.selectTab("routing", cx);
  await h.drain();
  assert.equal(session.handleEscape(cx).kind, "close_overlay", "Escape on Routing tab is not swallowed by Link editor");
  await session.selectTab("accounts", cx);
  assert.equal(session.getSnapshot().magpie.editor, null, "returning to Accounts does not resurrect closed Link editor");

  // 3. Switching Harness closes Link Override editor.
  session.openLinkEditor("magpie-alpha", cx);
  await h.drain();
  await session.selectHarness("antigravity", cx);
  assert.equal(session.handleEscape(cx).kind, "close_overlay", "Escape after Harness switch is not swallowed by Link editor");
  await session.selectHarness("claude", cx);
  assert.equal(session.getSnapshot().magpie.editor, null, "returning to Claude does not resurrect closed Link editor");

  // 4. Switching Machine closes Link Override editor.
  session.openLinkEditor("magpie-alpha", cx);
  await h.drain();
  await session.selectMachine("vps", cx);
  await h.drain();
  assert.equal(session.handleEscape(cx).kind, "close_overlay", "Escape after Machine switch is not swallowed by Link editor");
  await session.selectMachine(null, cx);
  await h.drain();
  assert.equal(session.getSnapshot().magpie.editor, null, "returning to Local does not resurrect closed Link editor");

  // 5. If the edited Link disappears during a status refresh, Escape ignores the hidden editor.
  session.openLinkEditor("magpie-alpha", cx);
  await h.drain();
  dropAlphaLink = true;
  await session.refreshStatus();
  assert.equal(session.getSnapshot().magpie.editor, null, "disappeared Link hides projected editor");
  assert.equal(session.handleEscape(cx).kind, "close_overlay", "stale hidden editor never swallows Escape");

  session.close();
});

test("unified capture-dismiss guard prevents trigger reopen for both Machine Selector menu and Link Override editor", async () => {
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") return ran("status-magpie-links");
      if (args[0] === "quota") return ran("quota-single-ok");
      if (args[0] === "link") return ran("link-models-capabilities");
      return { code: 0, stdout: "{}", stderr: "" };
    },
  });
  const { session, cx } = h;
  await session.start();

  // Machine Selector menu: capture close + bubble toggle in same event stays closed.
  session.toggleMachineMenu(cx);
  assert.equal(session.getSnapshot().ui.machineMenuOpen, true);
  session.closeMachineMenu(cx, { fromCapture: true });
  session.toggleMachineMenu(cx);
  assert.equal(session.getSnapshot().ui.machineMenuOpen, false);

  // Open again, click outside, 0ms timer resets guard, next click opens on first click.
  session.toggleMachineMenu(cx);
  assert.equal(session.getSnapshot().ui.machineMenuOpen, true);
  session.closeMachineMenu(cx, { fromCapture: true });
  assert.equal(session.getSnapshot().ui.machineMenuOpen, false);
  cx.afterTimers.findLast((t) => t.ms === 0).fire();
  session.toggleMachineMenu(cx);
  assert.equal(session.getSnapshot().ui.machineMenuOpen, true);
  session.closeMachineMenu(cx);

  // Link Override editor: same capture-dismiss contract.
  const editorId = () => session.getSnapshot().magpie.editor?.accountId ?? null;
  session.toggleLinkEditor("magpie-alpha", cx);
  await h.drain();
  assert.equal(editorId(), "magpie-alpha");

  session.closeLinkEditor(cx, { fromCapture: true });
  session.toggleLinkEditor("magpie-alpha", cx);
  assert.equal(editorId(), null);

  cx.afterTimers.findLast((t) => t.ms === 0).fire();
  session.toggleLinkEditor("magpie-alpha", cx);
  await h.drain();
  assert.equal(editorId(), "magpie-alpha");
  session.toggleLinkEditor("magpie-alpha", cx);
  assert.equal(editorId(), null, "clicking active trigger toggles editor closed");

  session.close();
});

test("copyText writes to clipboard, sets copiedId in unified snapshot, and clears after COPY_FEEDBACK_MS", () => {
  const h = createPanelSessionHarness();
  const { session, cx } = h;

  session.copyText("shell-init", 'eval "$(herdr-accounts routing shell-init --harness claude)"', cx);
  assert.deepEqual(cx.clipboard, ['eval "$(herdr-accounts routing shell-init --harness claude)"']);
  assert.equal(session.getSnapshot().ui.copiedId, "shell-init");
  assert.equal(cx.afterTimers.length, 1);
  assert.equal(cx.afterTimers[0].ms, COPY_FEEDBACK_MS);

  cx.afterTimers[0].fire();
  assert.equal(session.getSnapshot().ui.copiedId, null);
  session.close();
});

test("armRemove schedules 3.5s auto-disarm timer and startSignIn schedules 3s fast-poll; close() cancels all timers and releases handles", async () => {
  const h = createPanelSessionHarness();
  const { session, cx, handles } = h;
  session.startLiveRuntime(cx);
  await cx.tasks[0].promise;

  // Arm remove on unsigned profile `work` (0 live sessions).
  assert.equal(session.armRemove("work", cx), true);
  assert.equal(session.getSnapshot().removeConfirm?.accountId, "work");
  const disarmTimer = cx.afterTimers.find((t) => t.ms === CONFIRM_REMOVE_MS);
  assert.ok(disarmTimer, "schedules 3.5s disarm timer");

  h.advance(CONFIRM_REMOVE_MS + 10);
  disarmTimer.fire();
  assert.equal(session.getSnapshot().removeConfirm, null);

  // Start sign-in on `work` -> schedules 3s fast-poll timer.
  session.startSignIn("work", cx);
  const fastTimer = cx.everyTimers.find((t) => t.ms === TERMINAL_POLL_MS);
  assert.ok(fastTimer, "schedules 3s fast-poll timer for Sign-in Terminal");

  // close() cancels every timer/task and releases GPUI handles synchronously.
  session.close();
  for (const t of cx.everyTimers) assert.equal(t.cancelled, true);
  assert.equal(handles.profileInput.released, true);
  assert.equal(handles.rootFocus.released, true);
  assert.equal(handles.machineMenuFocus.released, true);
  assert.equal(handles.endpointFormFocus.released, true);
  assert.equal(handles.linkEditorFocus.released, true);
  assert.equal(handles.scrollHandle.released, true);
  for (const inp of Object.values(handles.endpointInputs)) {
    assert.equal(inp.released, true);
  }
});

test("Set-key Terminal launched directly from a pending API Endpoint Account card schedules 3s fast-poll and stops once stored", async () => {
  let keyStored = false;
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-endpoints");
        if (keyStored) {
          const acc = doc.harnesses.claude.accounts.find((a) => a.id === "pending");
          acc.endpoint.keyState = "stored";
          acc.loggedIn = true;
        }
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session, cx } = h;
  await session.start();

  // Clicking Set key on pending card immediately schedules the 3s fast-poll timer.
  session.startSetEndpointKey("pending", cx);
  assert.equal(session.getSnapshot().settingKey?.accountId, "pending");
  const fastTimers = cx.everyTimers.filter((t) => t.ms === TERMINAL_POLL_MS);
  assert.equal(fastTimers.length, 1, "direct Set-key starts 3s fast-poll timer");
  assert.equal(fastTimers[0].cancelled, false);

  // After 3s while still pending: polls status and keeps fast-poll timer active.
  h.advance(TERMINAL_POLL_MS);
  fastTimers[0].fire();
  await h.drain();
  assert.equal(session.getSnapshot().settingKey?.accountId, "pending");
  assert.equal(fastTimers[0].cancelled, false);

  // User enters key in terminal; next 3s tick detects stored key and cancels fast-poll!
  keyStored = true;
  h.advance(TERMINAL_POLL_MS);
  fastTimers[0].fire();
  await h.drain();
  assert.equal(session.getSnapshot().settingKey, null);
  assert.equal(session.getSnapshot().notice?.level, "success");
  assert.equal(fastTimers[0].cancelled, true, "fast-poll cancels once Set-key resolves");

  session.close();
});

test("creating a stored-secret API Endpoint Account via form automatically starts 3s fast-poll for its follow-up Set-key Terminal", async () => {
  let keyStored = false;
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-endpoints");
        if (keyStored) {
          const acc = doc.harnesses.claude.accounts.find((a) => a.id === "pending");
          acc.endpoint.keyState = "stored";
          acc.loggedIn = true;
        }
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      if (args[0] === "endpoint" && args[1] === "create") return ran("endpoint-create-pending");
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session, cx, handles } = h;
  await session.start();

  // Fill create form with stored key source (default) and submit via Panel Session.
  session.openEndpointForm("create", null, cx);
  handles.endpointInputs.id.set_value("fresh");
  handles.endpointInputs.baseUrl.set_value("https://gateway.example.com/anthropic");
  handles.endpointInputs["model.main"].set_value("claude-sonnet-4-6");

  const rootBeforeSubmit = handles.rootFocus.focusedCount;
  session.submitEndpointForm(cx);
  await h.drain();

  assert.equal(session.getSnapshot().ui.endpointForm.open, false, "form closes on create");
  assert.equal(handles.rootFocus.focusedCount, rootBeforeSubmit + 1, "successful form submit restores rootFocus");
  assert.equal(session.getSnapshot().settingKey?.accountId, "pending", "follow-up Set-key watcher starts");
  const fastTimer = cx.everyTimers.find((t) => t.ms === FAST_POLL_MS);
  assert.ok(fastTimer, "3s fast-poll reconciles automatically after stored-secret endpoint creation");
  assert.equal(fastTimer.cancelled, false);

  // Replace-key on an already-stored endpoint does NOT watch or start fast-poll.
  keyStored = true;
  h.advance(FAST_POLL_MS);
  fastTimer.fire();
  await h.drain();
  assert.equal(fastTimer.cancelled, true, "fast-poll stops once stored");

  const timersBeforeReplace = cx.everyTimers.length;
  session.startSetEndpointKey("pending", cx);
  assert.equal(session.getSnapshot().settingKey, null);
  assert.equal(cx.everyTimers.length, timersBeforeReplace, "replacing an already-stored key does not start fast-poll");

  session.close();
});

test("concurrent Sign-in and Set-key share one 3s fast-poll timer until both settle, and visibility-gate probes while honoring timeout", async () => {
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-endpoints");
        // Add an unsigned managed profile so both watchers can run concurrently.
        doc.harnesses.claude.accounts.push({
          id: "work",
          kind: "oauth-profile",
          loggedIn: false,
          active: false,
          liveSessions: [],
          capabilities: { canRemove: true, canSync: true, canSignIn: true, canLaunchTab: true },
        });
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session, cx } = h;
  await session.start();

  session.startSignIn("work", cx);
  session.startSetEndpointKey("pending", cx);
  const fastTimers = cx.everyTimers.filter((t) => t.ms === FAST_POLL_MS);
  assert.equal(fastTimers.length, 1, "concurrent Sign-in + Set-key share a single 3s fast-poll timer");

  // While window is hidden, fast-poll tick does NOT call status exec.
  h.setWindow({ visible: false, active: false, platform: "macos" });
  const execsWhileHidden = h.execCalls.length;
  h.advance(FAST_POLL_MS);
  fastTimers[0].fire();
  await h.drain();
  assert.equal(h.execCalls.length, execsWhileHidden, "hidden window skips status probes");

  // Timeout still triggers even while hidden, stopping the fast-poll timer.
  h.advance(TERMINAL_TIMEOUT_MS);
  fastTimers[0].fire();
  await h.drain();
  assert.equal(session.getSnapshot().signingIn, null);
  assert.equal(session.getSnapshot().settingKey, null);
  assert.equal(fastTimers[0].cancelled, true);

  session.close();
});

test("submitCreateProfile validates draft, clears input on success, and keeps draft on invalid name", async () => {
  const h = createPanelSessionHarness();
  const { session, cx, handles } = h;
  session.startLiveRuntime(cx);
  await cx.tasks[0].promise;

  // Invalid reserved name -> keeps input draft so user can edit it.
  handles.profileInput.set_value("default");
  await session.submitCreateProfile(cx).promise;
  assert.equal(handles.profileInput.value(), "default");
  assert.equal(session.getSnapshot().notice?.level, "error");

  // Valid name -> creates profile and clears input.
  handles.profileInput.set_value("work");
  await session.submitCreateProfile(cx).promise;
  assert.equal(handles.profileInput.value(), "");
  assert.equal(session.getSnapshot().notice?.level, "success");

  session.close();
});

test("Sync and CLI install repaint intermediate progress through the unified async runner with zero ad-hoc repaint timers", async () => {
  const gates = {};
  const hold = (name) => new Promise((resolve) => (gates[name] = resolve));
  let holdStatus = false;
  let installed = false;

  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") {
        if (holdStatus) await hold("status");
        if (!installed) throw new Error("ENOENT");
        return ran("status-multi-healthy");
      }
      if (args[0] === "quota") return ran("quota-healthy-critical");
      if (args[0] === "sync") {
        await hold("sync");
        return ran("sync-all");
      }
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
    installCli: async ({ onStep }) => {
      onStep?.("Downloading…");
      await hold("install-step");
      installed = true;
      return { ok: true, executable: "/Users/dev/.local/bin/herdr-accounts", reported: "0.7.0" };
    },
  });
  const { session, cx } = h;
  const settle = () => new Promise((r) => setImmediate(r));

  await session.start();
  assert.equal(session.getSnapshot().cliState, "missing");

  // 1. CLI install repaints progress via unified async runner without any ad-hoc repaint timer!
  const timersBeforeInstall = cx.everyTimers.length;
  const paintsBeforeInstall = cx.notifyCount;
  session.installCli(cx);
  await settle();
  assert.equal(cx.everyTimers.length, timersBeforeInstall, "installCli uses ZERO ad-hoc repaint timers");
  assert.equal(session.getSnapshot().install.busy, true);
  assert.equal(session.getSnapshot().install.step, "Downloading…");
  assert.ok(cx.notifyCount > paintsBeforeInstall, "installCli repaints intermediate step immediately");

  gates["install-step"]();
  await h.drain();
  assert.equal(session.getSnapshot().install.busy, false);
  assert.equal(session.getSnapshot().cliState, "ok");

  // 2. Sync repaints Syncing… immediately, then its notice before status refresh answers.
  holdStatus = true;
  const paintsBeforeSync = cx.notifyCount;
  session.syncAll(cx);
  await settle();
  assert.equal(session.getSnapshot().busy, "sync");
  const paintsWhileSyncing = cx.notifyCount;
  assert.ok(paintsWhileSyncing > paintsBeforeSync, "Syncing… is painted before engine answers");

  gates.sync();
  await settle();
  assert.ok(session.getSnapshot().notice, "Sync notice is ready before status answers");
  assert.ok(cx.notifyCount > paintsWhileSyncing, "notice is painted before status answers");

  gates.status();
  await h.drain();
  assert.equal(session.getSnapshot().busy, null);

  session.close();
});

test("restoreNativeSettings, saveEndpoint, and post-install refreshAll repaint mid-flight busy and notice updates via onProgress", async () => {
  const gates = {};
  const hold = (name) => new Promise((resolve) => (gates[name] = resolve));
  let holdStatus = false;
  let holdQuota = false;
  let installed = false;

  const h = createPanelSessionHarness({
    exec: async (_cmd, args) => {
      if (args[0] === "status") {
        if (holdStatus) await hold("status");
        if (!installed) throw new Error("ENOENT");
        return ran("status-endpoints");
      }
      if (args[0] === "quota") {
        if (holdQuota) await hold("quota");
        return okJson({ schemaVersion: 1, harnesses: { claude: { accounts: [] } } });
      }
      if (args[0] === "native" && args[1] === "restore") {
        await hold("native");
        return okJson({ schemaVersion: 1, harness: "claude", restoredBy: "magpie", nativeOverride: null });
      }
      if (args[0] === "endpoint" && args[1] === "create") {
        await hold("endpoint");
        return ran("endpoint-create-pending");
      }
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
    installCli: async () => {
      installed = true;
      return { ok: true, executable: "/Users/dev/.local/bin/herdr-accounts", reported: "0.7.0" };
    },
  });
  const { session, cx } = h;
  const settle = () => new Promise((r) => setImmediate(r));

  await session.start();
  assert.equal(session.getSnapshot().cliState, "missing");

  // 1. Post-install refreshAll forwards onProgress so status completion repaints before quota settles.
  holdQuota = true;
  session.installCli(cx);
  await settle();
  await settle();
  const paintsBeforeQuota = cx.notifyCount;
  assert.equal(session.getSnapshot().cliState, "ok", "post-install status already arrived");
  assert.equal(session.getSnapshot().busy, "quota", "post-install quota is in flight");
  // Verify onProgress fired when status finished / quota started (not stuck at pre-refreshAll count).
  assert.ok(paintsBeforeQuota >= 4, "post-install refreshAll repaints mid-flight progress before quota resolves");
  gates.quota();
  holdQuota = false;
  await h.drain();
  assert.equal(session.getSnapshot().install.busy, false);

  // 2. restoreNativeSettings repaints busy === "native" mid-flight, then notice before status refresh answers.
  holdStatus = true;
  const paintsBeforeNative = cx.notifyCount;
  session.restoreNativeSettings(cx);
  await settle();
  assert.equal(session.getSnapshot().busy, "native");
  const paintsWhileNative = cx.notifyCount;
  assert.ok(paintsWhileNative > paintsBeforeNative, "restoreNativeSettings repaints busy='native' mid-flight");

  gates.native();
  await settle();
  assert.equal(session.getSnapshot().notice?.level, "success");
  assert.ok(cx.notifyCount > paintsWhileNative, "restoreNativeSettings repaints notice before status refresh answers");

  gates.status();
  await h.drain();
  assert.equal(session.getSnapshot().busy, null);

  // 3. saveEndpoint repaints busy === "endpoint" mid-flight, then notice before status refresh answers.
  const paintsBeforeEndpoint = cx.notifyCount;
  session.saveEndpoint(
    "create",
    {
      id: "fresh",
      displayName: "",
      baseUrl: "https://gateway.example.com/v1",
      models: { main: "claude-sonnet-4-6", opus: "", sonnet: "", haiku: "", fable: "", subagent: "" },
      effort: "",
      keySource: "env",
      keyEnv: "FRESH_KEY",
    },
    null,
    cx,
  );
  await settle();
  assert.equal(session.getSnapshot().busy, "endpoint");
  const paintsWhileEndpoint = cx.notifyCount;
  assert.ok(paintsWhileEndpoint > paintsBeforeEndpoint, "saveEndpoint repaints busy='endpoint' mid-flight");

  gates.endpoint();
  await settle();
  assert.equal(session.getSnapshot().notice?.level, "success");
  assert.ok(cx.notifyCount > paintsWhileEndpoint, "saveEndpoint repaints notice before status refresh answers");

  gates.status();
  await h.drain();
  assert.equal(session.getSnapshot().busy, null);

  session.close();
});

test("Panel Session projects uniform localized metaText across Default, Managed Profile, API Endpoint, and Magpie Link cards on Claude and Antigravity", async () => {
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-multi-harness");
        // Combine all four Account kinds on Claude Code so one snapshot covers every card kind.
        const epDoc = fixtureJson("status-endpoints");
        const linkDoc = fixtureJson("status-magpie-links");
        const pendingEp = epDoc.harnesses.claude.accounts.find((a) => a.id === "pending");
        const relayEp = epDoc.harnesses.claude.accounts.find((a) => a.id === "relay");
        const alphaLink = linkDoc.harnesses.claude.accounts.find((a) => a.id === "magpie-alpha");
        const betaLink = linkDoc.harnesses.claude.accounts.find((a) => a.id === "magpie-beta");
        alphaLink.liveSessions = [{ pid: 9001, sessionId: "s-link", cwd: "/Users/dev/app" }];
        const unsignedProfile = {
          id: "fresh",
          kind: "oauth-profile",
          isDefault: false,
          loggedIn: false,
          status: "needs_auth",
          capabilities: { canSignIn: true, canRemove: true },
          liveSessions: [],
        };
        const claudeDefault = doc.harnesses.claude.accounts.find((a) => a.id === "default");
        claudeDefault.plan = "Max 20x";
        claudeDefault.liveSessions = [{ pid: 101 }, { pid: 102 }];
        const signedInProfile = {
          id: "work",
          kind: "oauth-profile",
          isDefault: false,
          loggedIn: true,
          status: "ready",
          plan: "",
          capabilities: { canSetDefault: true, canLaunchTab: true, canSync: true, canRemove: true },
          liveSessions: [],
        };
        doc.harnesses.claude.capabilities.magpieLinks = true;
        doc.harnesses.claude.accounts.push(signedInProfile, unsignedProfile, pendingEp, relayEp, alphaLink, betaLink);
        doc.harnesses.claude.magpie = linkDoc.harnesses.claude.magpie;
        return okJson(doc);
      }
      if (args[0] === "quota") return ran("quota-multi-harness");
      throw new Error(`unexpected exec: ${args.join(" ")}`);
    },
  });
  const { session } = h;
  await session.start();

  const cardById = (id, tr) => session.getSnapshot(tr).cards.find((c) => c.id === id);

  // English metaText across all four Account kinds.
  assert.equal(cardById("default").metaText, "Max 20x · 2 live");
  assert.equal(cardById("work").metaText, "0 live");
  assert.equal(cardById("fresh").metaText, "Not signed in");
  assert.equal(cardById("pending").metaText, "API · 0 live");
  assert.equal(cardById("relay").metaText, "API · 0 live");
  assert.equal(cardById("magpie-alpha").metaText, "effort high · 1 live");
  assert.equal(cardById("magpie-beta").metaText, "");

  // Switching Display Language live re-localizes metaText for every card kind.
  const fr = createTranslator("fr");
  assert.equal(cardById("default", fr).metaText, "Max 20x · 2 en cours");
  assert.equal(cardById("work", fr).metaText, "0 en cours");
  assert.equal(cardById("fresh", fr).metaText, "Non connecté");
  assert.equal(cardById("pending", fr).metaText, "API · 0 en cours");
  assert.equal(cardById("magpie-alpha", fr).metaText, "effort high · 1 en cours");

  // Switching to Antigravity Harness projects Antigravity cards with uniform metaText.
  session.selectHarness("antigravity");
  const agyDefault = cardById("default");
  assert.equal(agyDefault.kind, "oauth-profile");
  assert.equal(agyDefault.metaText, "0 live");
  const agyAcc2 = cardById("acc2");
  assert.equal(agyAcc2.metaText, "0 live");

  session.close();
});
