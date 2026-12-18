// End-to-end Mod unit & view tests for the Antigravity CLI (agy) Harness:
// - Multi-harness & Antigravity-only controller resolution against recorded fixtures
// - Dual-pool grouped Quota Snapshots and group-aware Switch Suggestion
// - Capability gating (hiding API Endpoints, Magpie Links, Native Override on Antigravity)
// - Fail-Closed incompatibility and non-blocking duplicate-email warnings
// - Sign-in Terminal launch planning (--no-browser on remote/headless Linux) + post-login polling
// - Routing view Harness filter strip, per-(machine, harness) hook/upgrade flow, and runtime wiring
// - All 8 locales produce clean, placeholder-free Antigravity projections

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { TERMINAL_POLL_MS } from "../mods/account-manager/core/panel-session.js";
import { createPanelSessionHarness, fixtureJson, okJson } from "./helpers/panel-session-harness.js";
import { SUPPORTED_LOCALES, createTranslator, localizeMessage } from "../mods/account-manager/core/i18n.js";
import { hookInactiveReason, projectRoutingView, projectBrokenPointer } from "../mods/account-manager/core/routing.js";
import { projectCard } from "../mods/account-manager/core/cards.js";
import { projectSuggestion } from "../mods/account-manager/core/switch-suggestion.js";
import { formatSyncNotice } from "../mods/account-manager/core/sync-notice.js";

const T0 = 1_733_800_000_000;

function createAgyHarness({ exec, platform = "macos", machine = null, spaces = null, now = T0 } = {}) {
  const defaultSpaces = spaces ?? [
    { id: "s1", name: "app", folder: "/Users/dev/app", machine: null, active: true },
    { id: "vps/s2", name: "srv", folder: "/home/dev/srv", machine: "vps", active: false },
  ];
  return createPanelSessionHarness({
    now,
    window: { visible: true, active: true, platform },
    spaces: defaultSpaces,
    machines: [
      { name: null, layout: "ready" },
      { name: "vps", layout: "ready" },
    ],
    focused: { space: machine === "vps" ? "vps/s2" : "s1" },
    exec: (_cmd, args, opts) => exec(args, opts),
  });
}

test("Antigravity-only Linux Machine auto-resolves activeHarness to antigravity across all mutations and Sign-in Terminal", async () => {
  let signedInWork = false;
  const h = createAgyHarness({
    machine: "vps",
    platform: "macos",
    exec: (args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-antigravity-only");
        if (signedInWork) {
          const w = doc.harnesses.antigravity.accounts.find((a) => a.id === "work");
          w.loggedIn = true;
          w.status = "ready";
          w.email = "agy-work@example.com";
          w.identitySubtitle = "agy-work@example.com";
        }
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson(fixtureJson("quota-antigravity-dual-pool"));
      if (args[0] === "create") return okJson(fixtureJson("create-antigravity-work"));
      if (args[0] === "use") return okJson(fixtureJson("use-antigravity-acc2"));
      if (args[0] === "sync") return okJson(fixtureJson("sync-antigravity-acc2"));
      if (args[0] === "remove") return okJson(fixtureJson("remove-antigravity-work"));
      if (args[0] === "routing" && args[1] === "shim" && args[2] === "install") {
        return okJson(fixtureJson("routing-shim-install-antigravity"));
      }
      if (args[0] === "routing" && args[1] === "shim" && args[2] === "uninstall") {
        return okJson(fixtureJson("routing-shim-uninstall-antigravity"));
      }
      throw new Error(`unexpected cli call: ${args.join(" ")}`);
    },
  });

  const { session } = h;
  await session.start();

  const snap = session.getSnapshot();
  assert.equal(snap.showHarnessFilter, false, "single-harness Machine hides Harness filter strip");
  assert.equal(snap.activeHarness.id, "antigravity");
  assert.equal(snap.activeHarness.capabilities.apiEndpoints, false);
  assert.equal(snap.activeHarness.capabilities.magpieLinks, false);
  assert.equal(snap.routing.command, "agy");
  assert.equal(snap.routing.shimDir, "/home/dev/.gemini/agy-profiles/bin");

  // Default card has 4 grouped dual-pool windows; unsigned work card shows Antigravity remove confirm.
  const defCard = snap.cards.find((c) => c.id === "default");
  assert.equal(defCard.quota.windows.length, 4);
  assert.equal(defCard.quota.windows[0].group, "Gemini Models");
  assert.equal(defCard.quota.windows[2].group, "Claude and GPT models");
  const workCard = snap.cards.find((c) => c.id === "work");
  assert.match(workCard.actions.remove.confirmCopy, /~\/\.gemini\/antigravity-cli/);

  // Group-aware Switch Suggestion carries windowGroup and dismisses until reset.
  assert.equal(snap.suggestion.fromId, "default");
  assert.equal(snap.suggestion.toId, "acc2");
  assert.equal(snap.suggestion.windowGroup, "Gemini Models");
  assert.equal(snap.suggestion.toUsedPct, 15);
  await session.dismissSuggestion();
  assert.equal(session.getSnapshot().suggestion, null, "dismissed grouped suggestion stays hidden");

  // Every mutation auto-targets --harness antigravity (never --harness claude).
  await session.createProfile("work");
  await session.useAccount("acc2");
  await session.syncProfile("acc2");
  session.armRemove("work");
  await session.confirmRemove("work");
  session.launchNewTab("acc2");
  await session.installShim();
  await session.uninstallShim();

  const harnessFlags = (cmd) =>
    h.execCalls
      .filter((c) => c.args[0] === cmd)
      .map((c) => c.args[c.args.indexOf("--harness") + 1]);
  assert.deepEqual(harnessFlags("create"), ["antigravity"]);
  assert.deepEqual(harnessFlags("use"), ["antigravity"]);
  assert.deepEqual(harnessFlags("sync"), ["antigravity"]);
  assert.deepEqual(harnessFlags("remove"), ["antigravity"]);
  assert.deepEqual(
    h.execCalls
      .filter((c) => c.args[0] === "routing" && c.args[1] === "shim")
      .map((c) => c.args[c.args.indexOf("--harness") + 1]),
    ["antigravity", "antigravity"],
  );
  assert.deepEqual(h.runCalls[0].args.argv, [
    "herdr-accounts",
    "run",
    "--harness",
    "antigravity",
    "acc2",
  ]);

  // Remote Linux Sign-in Terminal appends --no-browser and polls with --refresh-identity.
  session.startSignIn("work");
  assert.deepEqual(h.runCalls.at(-1).args.argv, [
    "herdr-accounts",
    "run",
    "--harness",
    "antigravity",
    "work",
    "--",
    "login",
    "--no-browser",
  ]);
  signedInWork = true;
  h.advance(TERMINAL_POLL_MS);
  await session.tick();
  assert.equal(session.getSnapshot().signingIn, null);
  assert.ok(
    h.execCalls.some((c) => c.args[0] === "status" && c.args.includes("--refresh-identity")),
    "Antigravity Sign-in Terminal polling passes --refresh-identity to bypass negative identity cache",
  );
  assert.ok(
    h.execCalls.some(
      (c) => c.args[0] === "quota" && c.args.includes("--harness") && c.args.includes("antigravity") && c.args.includes("work"),
    ),
    "post-login polling probes Antigravity quota for the newly signed-in account",
  );
});

test("status --json headless drives --no-browser on local Linux without any faked host port, and deferred sync notice names settings.json", async () => {
  // Local headless Linux (status.headless === true) -> appends --no-browser.
  const headless = createAgyHarness({
    machine: null,
    platform: "linux",
    exec: (args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-antigravity-only");
        doc.platform = "linux";
        doc.headless = true;
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson(fixtureJson("quota-antigravity-dual-pool"));
      if (args[0] === "sync") {
        return okJson({
          schemaVersion: 1,
          harness: "antigravity",
          account: "acc2",
          linked: [],
          unshared: [],
          overwritten: [],
          deferred: "live_session",
        });
      }
      throw new Error(`unexpected cli call: ${args.join(" ")}`);
    },
  });
  await headless.session.start();
  headless.session.startSignIn("work");
  assert.deepEqual(headless.runCalls.at(-1).args.argv, [
    "herdr-accounts",
    "run",
    "--harness",
    "antigravity",
    "work",
    "--",
    "login",
    "--no-browser",
  ]);

  // Deferred sync notice on Antigravity reports settings.json (not .claude.json).
  await headless.session.syncProfile("acc2");
  const syncNotice = headless.session.getSnapshot().notice;
  assert.equal(syncNotice.level, "warning");
  assert.equal(localizeMessage("en", syncNotice.text), "Synced acc2 · settings.json deferred (live session on acc2)");

  // Local desktop Linux (status.headless === false) -> opens browser (no --no-browser).
  let defaultSignedIn = false;
  const desktop = createAgyHarness({
    machine: null,
    platform: "linux",
    exec: (args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-antigravity-only");
        doc.platform = "linux";
        doc.headless = false;
        doc.harnesses.antigravity.accounts[0].loggedIn = defaultSignedIn;
        doc.harnesses.antigravity.accounts[0].status = defaultSignedIn ? "ready" : "needs_auth";
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson(fixtureJson("quota-antigravity-dual-pool"));
      throw new Error(`unexpected cli call: ${args.join(" ")}`);
    },
  });
  await desktop.session.start();
  desktop.session.startSignIn("default");
  assert.deepEqual(desktop.runCalls.at(-1).args.argv, [
    "herdr-accounts",
    "run",
    "--harness",
    "antigravity",
    "default",
    "--",
    "login",
  ]);
  // Default Account Sign-in Terminal polling uses --refresh-identity and completes immediately.
  defaultSignedIn = true;
  desktop.advance(TERMINAL_POLL_MS);
  await desktop.session.tick();
  assert.equal(desktop.session.getSnapshot().signingIn, null);
  assert.ok(
    desktop.execCalls.some((c) => c.args[0] === "status" && c.args.includes("--refresh-identity")),
    "Default Account sign-in poll passes --refresh-identity",
  );
});

test("multi-harness Machine with Magpie Links includes antigravity-cli in fast quota sources", async () => {
  const h = createAgyHarness({
    exec: (args) => {
      if (args[0] === "status") {
        const multi = fixtureJson("status-multi-harness");
        const magpie = fixtureJson("status-magpie-links");
        multi.harnesses.claude.accounts = magpie.harnesses.claude.accounts;
        multi.harnesses.claude.capabilities.magpieLinks = true;
        multi.harnesses.claude.magpie = magpie.harnesses.claude.magpie;
        return okJson(multi);
      }
      if (args[0] === "quota") return okJson(fixtureJson("quota-multi-harness"));
      throw new Error(`unexpected cli call: ${args.join(" ")}`);
    },
  });

  await h.session.start();

  const quotaCalls = h.execCalls.filter((c) => c.args[0] === "quota");
  const fastCall = quotaCalls.find((c) => c.args.includes("--source") && c.args[c.args.indexOf("--source") + 1].includes("anthropic-oauth"));
  assert.ok(fastCall, "expected fast quota call");
  const fastSources = fastCall.args[fastCall.args.indexOf("--source") + 1].split(",");
  assert.ok(fastSources.includes("antigravity-cli"), "fast quota call includes antigravity-cli alongside anthropic-oauth");
});

test("Fail-Closed incompatible agy binary and non-blocking duplicate-email warnings project cleanly onto cards", async () => {
  const incompat = createAgyHarness({
    exec: (args) => {
      if (args[0] === "status") return okJson(fixtureJson("status-antigravity-incompatible"));
      if (args[0] === "quota") return okJson(fixtureJson("quota-antigravity-dual-pool"));
      throw new Error(`unexpected cli call: ${args.join(" ")}`);
    },
  });
  await incompat.session.start();
  const incompatCards = incompat.session.getSnapshot().cards;
  const defOk = incompatCards.find((c) => c.id === "default");
  const acc2Blocked = incompatCards.find((c) => c.id === "acc2");

  assert.equal(defOk.warning, null);
  assert.equal(defOk.actions.newTab.visible, true, "default remains launchable on incompatible agy");
  assert.equal(acc2Blocked.warning.code, "agy_incompatible");
  assert.equal(acc2Blocked.warning.blocking, true);
  assert.equal(acc2Blocked.actions.newTab.visible, false);
  assert.equal(acc2Blocked.actions.signIn.visible, false);
  assert.equal(acc2Blocked.actions.setDefault.visible, false);
  assert.equal(acc2Blocked.showQuotaBars, false);
  assert.equal(acc2Blocked.actions.remove.visible, true, "incompatible Managed Profile can still be removed");

  const dup = createAgyHarness({
    exec: (args) => {
      if (args[0] === "status") return okJson(fixtureJson("status-antigravity-duplicate-email"));
      if (args[0] === "quota") return okJson(fixtureJson("quota-antigravity-dual-pool"));
      throw new Error(`unexpected cli call: ${args.join(" ")}`);
    },
  });
  await dup.session.start();
  const dupCards = dup.session.getSnapshot().cards;
  const dupDef = dupCards.find((c) => c.id === "default");
  const dupProfile = dupCards.find((c) => c.id === "dup");
  assert.equal(dupDef.duplicateWarning, "Same email as dup");
  assert.equal(dupProfile.duplicateWarning, "Same email as default");
  assert.equal(dupProfile.actions.setDefault.visible, true, "duplicate email warning is non-blocking");
  assert.equal(dupProfile.actions.newTab.visible, true, "duplicate email warning is non-blocking");
});

test("session selectHarness awaits hook load on Routing tab and upgradeShellHook dispatches upgrade", async () => {
  const h = createPanelSessionHarness({
    exec: (_cmd, args) => {
      if (args[0] === "status") return okJson(fixtureJson("status-multi-harness"));
      if (args[0] === "quota") return okJson(fixtureJson("quota-multi-harness"));
      if (args[0] === "routing" && args[1] === "hook" && args[2] === "status") {
        return okJson(fixtureJson("hook-status-needs-upgrade"));
      }
      if (args[0] === "routing" && args[1] === "hook" && args[2] === "install") {
        return okJson(fixtureJson("hook-upgrade-install"));
      }
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  const { session, cx } = h;
  await session.start();
  await session.selectTab("routing");
  const notifiesBefore = cx.notifyCount;

  session.selectHarness("antigravity", cx);
  await h.drain();
  assert.equal(session.getSnapshot().activeHarness?.id, "antigravity");
  assert.ok(
    h.execCalls.some((c) => c.args[0] === "routing" && c.args[1] === "hook" && c.args[2] === "status" && c.args.includes("antigravity")),
    "selectHarness loads Shell Hook status for the newly selected Harness on Routing tab",
  );

  session.upgradeShellHook(cx);
  await h.drain();
  assert.ok(
    h.execCalls.some((c) => c.args[0] === "routing" && c.args[1] === "hook" && c.args[2] === "install"),
    "upgradeShellHook dispatches hook install",
  );
  assert.ok(cx.notifyCount >= notifiesBefore + 3);
  session.close();
});

test("Accounts and Routing GPUI views render Harness filter strip, grouped quotas, capability gating, warnings, and legacy hook upgrade", async () => {
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "gpui-kit") return { shortCircuit: true, url: "virtual:am-agy-gpui-kit" };
      if (specifier === "gpui-base") return { shortCircuit: true, url: "virtual:am-agy-gpui-base" };
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === "virtual:am-agy-gpui-kit") {
        return { shortCircuit: true, format: "module", source: `export const div = () => globalThis.__amAgyEl("div");` };
      }
      if (url === "virtual:am-agy-gpui-base") {
        return {
          shortCircuit: true,
          format: "module",
          source: `
            const mk = (tag) => () => globalThis.__amAgyEl(tag);
            export const h_flex = mk("h_flex");
            export const v_flex = mk("v_flex");
            export const Input = { new: (s) => globalThis.__amAgyEl("Input", s) };
            export const Popup = { new: (id, trigger) => globalThis.__amAgyEl("Popup", { id, trigger }) };
          `,
        };
      }
      return nextLoad(url, context);
    },
  });
  after(() => hook.deregister());

  globalThis.__amAgyEl = (tag) => {
    const node = { tag, elId: null, kids: [], handlers: {} };
    const proxy = new Proxy(node, {
      get(target, prop) {
        if (prop === "id") return (val) => { target.elId = val; return proxy; };
        if (prop === "child") return (c) => { if (c != null) target.kids.push(c); return proxy; };
        if (prop === "children") return (list) => { for (const c of list ?? []) if (c != null) target.kids.push(c); return proxy; };
        if (prop === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
        if (prop === "on_click") return (fn) => { target.handlers.click = fn; return proxy; };
        if (prop in target) return target[prop];
        return () => proxy;
      },
    });
    return proxy;
  };

  const walk = (root, out = []) => {
    if (Array.isArray(root)) {
      for (const item of root) walk(item, out);
    } else if (root && typeof root === "object") {
      out.push(root);
      for (const c of root.kids ?? []) walk(c, out);
    }
    return out;
  };
  const textsOf = (root) => {
    const out = [];
    for (const n of walk(root)) {
      for (const c of n.kids ?? []) if (typeof c === "string") out.push(c);
    }
    return out;
  };
  const findById = (root, id) => walk(root).find((n) => n.elId === id);

  const accountsView = await import("../mods/account-manager/views/accounts-view.js");
  const routingView = await import("../mods/account-manager/views/routing-view.js");
  const t = new Proxy({}, { get: (_o, k) => `#${String(k).slice(0, 6).padEnd(6, "0")}` });
  const tr = createTranslator("en");
  const clicked = [];
  const actions = {
    selectHarness: (id) => clicked.push(["selectHarness", id]),
    upgradeShellHook: () => clicked.push(["upgradeShellHook"]),
    disableShellHook: () => clicked.push(["disableShellHook"]),
    enableShellHook: () => clicked.push(["enableShellHook"]),
    copyText: () => {},
    useAccount: () => {},
    dismissSuggestion: () => {},
    dismissNotice: () => {},
    refreshAll: () => {},
    setAutoQuota: () => {},
    installShim: () => {},
    uninstallShim: () => {},
    syncAll: () => {},
    submitCreateProfile: () => {},
    handleEscape: () => {},
    disarmRemove: () => {},
    armRemove: () => {},
    confirmRemove: () => {},
    launchNewTab: () => {},
    startSignIn: () => {},
    syncProfile: () => {},
    retryQuota: () => {},
    openEndpointForm: () => {},
  };

  // Build real Antigravity snapshot from multi-harness fixtures + duplicate & incompatible diagnostics.
  const h = createAgyHarness({
    exec: (args) => {
      if (args[0] === "status") {
        const doc = fixtureJson("status-multi-harness");
        doc.harnesses.antigravity.accounts[0].duplicateOf = ["acc2"];
        doc.harnesses.antigravity.accounts[2].warningCode = "agy_incompatible";
        doc.harnesses.antigravity.accounts[2].warningDetail = "missing app_data_dir";
        doc.harnesses.antigravity.accounts[2].capabilities.canLaunchTab = false;
        return okJson(doc);
      }
      if (args[0] === "quota") return okJson(fixtureJson("quota-multi-harness"));
      if (args[0] === "routing" && args[1] === "hook") return okJson(fixtureJson("hook-status-needs-upgrade"));
      throw new Error(`unexpected: ${args.join(" ")}`);
    },
  });
  await h.session.start();
  await h.session.selectHarness("antigravity");

  const accSnap = h.session.getSnapshot(tr);
  const accTree = accountsView.renderAccountsView(t, {
    snap: accSnap,
    mono: "JetBrains Mono",
    profileInput: { value: () => "" },
    endpointInputs: { id: {} },
    actions,
    tr,
  });
  const accTexts = textsOf(accTree);

  assert.ok(findById(accTree, "am-harness-filter"), "Accounts view shows Harness filter strip");
  assert.ok(findById(accTree, "am-quota-group-default-0"), "grouped quota pool 0 renders");
  assert.ok(findById(accTree, "am-quota-group-default-1"), "grouped quota pool 1 renders");
  assert.ok(accTexts.includes("Gemini Models"), "Gemini Models pool header visible");
  assert.ok(accTexts.includes("Claude and GPT models"), "Claude and GPT models pool header visible");
  assert.ok(accTexts.some((s) => s.includes("Gemini Models · 5h")), "group-aware Switch Suggestion names pool");
  assert.ok(findById(accTree, "am-duplicate-default"), "duplicate-email warning renders on card");
  assert.ok(findById(accTree, "am-warning-work"), "Fail-Closed incompatibility notice renders on card");
  assert.equal(accTexts.includes("+ API endpoint…"), false, "Claude-only + API endpoint… is hidden on Antigravity");
  assert.equal(accTexts.includes("Magpie Links"), false, "Claude-only Magpie Links is hidden on Antigravity");
  assert.equal(accTexts.some((s) => s.includes("Native settings override")), false, "Native Settings Override is hidden on Antigravity");

  // Routing view on multi-harness Machine shows Harness filter strip AND Upgrade Shell Hook button.
  await h.session.selectTab("routing");
  const rtSnap = h.session.getSnapshot(tr);
  const rtTree = routingView.renderRoutingView(t, {
    snap: rtSnap,
    mono: "JetBrains Mono",
    actions,
    tr,
  });
  const rtTexts = textsOf(rtTree);
  assert.ok(findById(rtTree, "am-harness-filter"), "Routing view shows Harness filter strip when 2+ Harnesses exist");
  const upgradeBtn = findById(rtTree, "am-shell-hook-upgrade");
  assert.ok(upgradeBtn, "Routing view shows Upgrade Shell Hook button when legacy block detected");
  assert.ok(rtTexts.includes("Upgrade Shell Hook"));
  upgradeBtn.handlers.click({}, {});
  assert.deepEqual(clicked.at(-1), ["upgradeShellHook"]);

  // Clicking Claude pill in Routing view invokes selectHarness("claude").
  const claudePill = findById(rtTree, "am-harness-claude");
  assert.ok(claudePill);
  claudePill.handlers.click({}, {});
  assert.deepEqual(clicked.at(-1), ["selectHarness", "claude"]);
});

test("all 8 built-in locales cleanly translate Antigravity cards, routing, hook upgrade, and grouped suggestions without leftover placeholders", () => {
  const unreplaced = /\{[a-zA-Z0-9_]+\}/;
  for (const { code } of SUPPORTED_LOCALES) {
    const tr = createTranslator(code);
    const agyCard = projectCard(
      {
        id: "acc2",
        kind: "oauth-profile",
        isDefault: false,
        loggedIn: true,
        status: "ready",
        duplicateOf: ["default"],
        warningCode: "agy_incompatible",
        warningDetail: "",
        capabilities: { canRemove: true, canSync: true },
        liveSessions: [],
      },
      { harnessId: "antigravity", tr },
    );
    const agyDefault = projectCard(
      { id: "default", kind: "oauth-profile", isDefault: true, loggedIn: false, status: "needs_auth", capabilities: {}, liveSessions: [] },
      { harnessId: "antigravity", tr },
    );
    assert.ok(agyCard.metaText && !unreplaced.test(agyCard.metaText), `${code} agyCard metaText clean`);
    assert.ok(agyDefault.metaText && !unreplaced.test(agyDefault.metaText), `${code} agyDefault metaText clean`);
    const rtUpgrade = projectRoutingView(
      {
        id: "antigravity",
        routing: { mode: "explicit-only", shell: "zsh", shellHookNeedsUpgrade: true, warningCode: "shell_hook_upgrade_needed" },
      },
      tr,
    );
    const broken = projectBrokenPointer(
      { id: "antigravity", activePointer: { state: "unresolved", value: "gone", detail: "missing" } },
      tr,
    );
    const sug = projectSuggestion(
      {
        id: "antigravity",
        activeAccount: "default",
        accounts: [
          { id: "default", isDefault: true },
          { id: "acc2", isDefault: false, label: "acc2" },
        ],
      },
      {
        fromAccount: "default",
        toAccount: "acc2",
        toUsedPct: 15,
        window: { id: "gemini-5h", label: "5h", usedPct: 95, resetsAt: null, group: "Gemini Models" },
      },
      { machine: "local", dismissals: [], now: T0, tr },
    );
    const aliasReason = localizeMessage(
      code,
      hookInactiveReason("installed", "~/.zshrc", { shellHookActive: false, shellProbed: true, commandType: "alias" }, "", {
        harnessId: "antigravity",
      }),
    );
    const agyDeferredSync = localizeMessage(
      code,
      formatSyncNotice([{ account: "acc2", unshared: [], overwritten: [], deferred: "live_session" }], {
        harness: "antigravity",
      }).text,
    );

    const rendered = [
      agyCard.duplicateWarning,
      agyCard.warning.title,
      agyCard.warning.detail,
      agyCard.actions.remove.confirmCopy,
      agyDefault.identitySubtitle,
      rtUpgrade.title,
      rtUpgrade.subtitle,
      tr("routing.brokenPointer.title", { command: broken.command }),
      tr("suggestion.windowWithGroup", { group: sug.windowGroup, window: sug.windowLabel }),
      tr("hook.upgrade"),
      tr("hook.upgradePrompt", { file: "~/.zshrc" }),
      aliasReason,
      agyDeferredSync,
    ];
    for (const str of rendered) {
      assert.ok(str && str.length > 0, `${code}: expected non-empty translation`);
      assert.doesNotMatch(str, unreplaced, `${code}: unreplaced placeholder in "${str}"`);
    }
    assert.ok(aliasReason.includes("agy"), `${code}: alias inactive reason mentions agy`);
    assert.ok(agyDeferredSync.includes("settings.json"), `${code}: Antigravity deferred sync mentions settings.json`);
    assert.equal(agyDeferredSync.includes(".claude.json"), false, `${code}: Antigravity deferred sync must not mention .claude.json`);
  }
});
