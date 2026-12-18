import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TARGET_DEFINITIONS } from "../mods/status-bar-editor/core/capabilities.js";
import { adoptionStateTone } from "../mods/status-bar-editor/core/ui-text.js";
import { LOCAL_MACHINE_ID, LOCAL_MACHINE_LABEL } from "../mods/status-bar-editor/core/machines.js";
import {
  ARBOR_SETTINGS_OVERLAY_MODE,
  FULL_EDITOR_OVERLAY_SPEC,
  VALID_LAUNCH_ACTIONS,
  VALID_LAUNCH_TABS,
  buildFullEditorLaunch,
  isEmbeddedSettingsMode,
  launchFullEditor,
  normalizeLaunchProps,
  projectSettingsEntryState,
  resolveLaunchMachine,
} from "../mods/status-bar-editor/core/settings-entry.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MOD_DIR = path.resolve(__dirname, "../mods/status-bar-editor");
const RESERVED_ARBOR_SETTINGS_TABS = new Set(["general", "canopy", "bars", "shortcuts"]);

test("mod.json declares valid ADR 0017 arborSettings manifest matching overlay spec", async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(MOD_DIR, "mod.json"), "utf8"));
  const ext = manifest.arborSettings;

  assert.ok(ext && typeof ext === "object" && !Array.isArray(ext), "arborSettings must be an object");
  assert.equal(typeof ext.id, "string");
  assert.ok(ext.id.trim().length > 0 && !/\s/.test(ext.id), "arborSettings.id must be non-empty without whitespace");
  assert.ok(
    !RESERVED_ARBOR_SETTINGS_TABS.has(ext.id.toLowerCase()),
    "arborSettings.id must not collide with built-in Arbor Settings tabs"
  );
  assert.equal(ext.id, "status-bar-editor");

  assert.equal(typeof ext.title, "string");
  assert.ok(ext.title.trim().length > 0, "arborSettings.title must be non-empty");
  assert.equal(ext.title, "Status Bar");

  assert.equal(typeof ext.order, "number");
  assert.ok(Number.isFinite(ext.order), "arborSettings.order must be finite");
  assert.equal(ext.order, 60);

  assert.deepEqual(
    Object.keys(ext.titles).sort(),
    ["de", "es", "fr", "ja", "ko", "zh-CN", "zh-TW"],
    "arborSettings.titles localizes the tab title for every non-en Arbor locale"
  );
  for (const [code, title] of Object.entries(ext.titles)) {
    assert.ok(typeof title === "string" && title.trim().length > 0, `arborSettings.titles.${code} must be non-empty`);
  }

  assert.deepEqual(manifest.overlay, {
    kind: FULL_EDITOR_OVERLAY_SPEC.kind,
    width: FULL_EDITOR_OVERLAY_SPEC.width,
    height: FULL_EDITOR_OVERLAY_SPEC.height,
  });
});

test("isEmbeddedSettingsMode detects embedded flag or arbor-settings-tab overlayMode", () => {
  assert.equal(isEmbeddedSettingsMode(null, null), false);
  assert.equal(isEmbeddedSettingsMode({}, {}), false);
  assert.equal(isEmbeddedSettingsMode({ overlayMode: "settings" }, {}), false);
  assert.equal(isEmbeddedSettingsMode({ embedded: false }, { overlayMode: "other" }), false);

  assert.equal(isEmbeddedSettingsMode({ embedded: true }, null), true);
  assert.equal(isEmbeddedSettingsMode(null, { embedded: true }), true);
  assert.equal(isEmbeddedSettingsMode({ overlayMode: ARBOR_SETTINGS_OVERLAY_MODE }, null), true);
  assert.equal(isEmbeddedSettingsMode(null, { overlayMode: ARBOR_SETTINGS_OVERLAY_MODE }), true);
});

test("normalizeLaunchProps validates tabs, actions, and explicit local vs remote initialMachine", () => {
  assert.deepEqual(normalizeLaunchProps(null), {
    hasInitialMachine: false,
    initialMachine: null,
    initialTab: null,
    initialAction: null,
  });

  for (const tab of VALID_LAUNCH_TABS) {
    assert.equal(normalizeLaunchProps({ initialTab: tab }).initialTab, tab);
  }
  for (const action of VALID_LAUNCH_ACTIONS) {
    assert.equal(normalizeLaunchProps({ initialAction: action }).initialAction, action);
  }

  assert.deepEqual(
    normalizeLaunchProps({ initialTab: "invalid-tab", initialAction: "reset" }),
    {
      hasInitialMachine: false,
      initialMachine: null,
      initialTab: null,
      initialAction: null,
    }
  );

  // Explicit null overrides remote focused space back to Local ("This computer")
  assert.deepEqual(normalizeLaunchProps({ initialMachine: null }), {
    hasInitialMachine: true,
    initialMachine: null,
    initialTab: null,
    initialAction: null,
  });

  // Explicit local sentinel or empty string normalizes to null with hasInitialMachine = true
  assert.deepEqual(normalizeLaunchProps({ initialMachine: LOCAL_MACHINE_ID }), {
    hasInitialMachine: true,
    initialMachine: null,
    initialTab: null,
    initialAction: null,
  });

  assert.deepEqual(
    normalizeLaunchProps({ initialMachine: "  devbox  ", initialTab: "codex", initialAction: "apply" }),
    {
      hasInitialMachine: true,
      initialMachine: "devbox",
      initialTab: "codex",
      initialAction: "apply",
    }
  );
});

test("resolveLaunchMachine honors explicit local/remote props and falls back cleanly", () => {
  const spaces = [{ id: "s1", active: true, machine: "remote-a" }];
  const discovered = [
    { id: null, isLocal: true, label: LOCAL_MACHINE_LABEL, state: "connected" },
    { id: "remote-a", isLocal: false, label: "remote-a", state: "connected" },
    { id: "remote-b", isLocal: false, label: "remote-b", state: "connected" },
  ];

  // No explicit machine -> defaults to focused active space's remote machine
  assert.equal(resolveLaunchMachine(normalizeLaunchProps({}), spaces, discovered), "remote-a");

  // Explicit null -> stays on local even when focused space is remote
  assert.equal(
    resolveLaunchMachine(normalizeLaunchProps({ initialMachine: null }), spaces, discovered),
    null
  );

  // Explicit known remote machine -> selects that machine
  assert.equal(
    resolveLaunchMachine(normalizeLaunchProps({ initialMachine: "remote-b" }), spaces, discovered),
    "remote-b"
  );

  // Unknown remote machine -> falls back to resolveDefaultMachine
  assert.equal(
    resolveLaunchMachine(normalizeLaunchProps({ initialMachine: "gone-box" }), spaces, discovered),
    "remote-a"
  );
});

test("buildFullEditorLaunch builds dialog overlay spec and tab.new command cleanly", () => {
  const plainDialog = buildFullEditorLaunch();
  assert.equal(plainDialog.kind, "overlay");
  assert.deepEqual(plainDialog.spec, { ...FULL_EDITOR_OVERLAY_SPEC });
  assert.equal("props" in plainDialog.spec, false);
  assert.deepEqual(plainDialog.fallbackCommand, {
    command: "mod.open",
    args: { name: "status-bar-editor" },
  });

  const targetDialog = buildFullEditorLaunch({
    mode: "dialog",
    tab: "pi",
    machine: null,
    action: "apply",
  });
  assert.deepEqual(targetDialog.spec.props, {
    initialTab: "pi",
    initialMachine: null,
    initialAction: "apply",
  });

  // Invalid tab/action are omitted while explicit remote machine is preserved
  const sanitizedTab = buildFullEditorLaunch({
    mode: "tab",
    tab: "bogus",
    machine: "devbox",
    action: "noop",
  });
  assert.deepEqual(sanitizedTab, {
    kind: "command",
    command: "tab.new",
    args: {
      mod: "status-bar-editor",
      props: { initialMachine: "devbox" },
    },
  });

  const plainTab = buildFullEditorLaunch({ mode: "tab" });
  assert.deepEqual(plainTab, {
    kind: "command",
    command: "tab.new",
    args: { mod: "status-bar-editor" },
  });
});

test("launchFullEditor closes existing overlay BEFORE launching dialog, fallback, or tab", () => {
  // Dialog via openOverlay
  const events1 = [];
  const host1 = {
    closeOverlay: (id) => events1.push(["closeOverlay", id]),
    openOverlay: (spec) => {
      events1.push(["openOverlay", spec]);
      return "new-overlay-id";
    },
    run: (cmd, args) => events1.push(["run", cmd, args]),
  };
  const res1 = launchFullEditor(host1, {
    mode: "dialog",
    tab: "claude",
    machine: null,
    replaceOverlayId: "arbor-settings-1",
  });
  assert.equal(res1.launched, true);
  assert.equal(events1.length, 2);
  assert.deepEqual(events1[0], ["closeOverlay", "arbor-settings-1"]);
  assert.equal(events1[1][0], "openOverlay");
  assert.deepEqual(events1[1][1], {
    ...FULL_EDITOR_OVERLAY_SPEC,
    props: { initialTab: "claude", initialMachine: null },
  });

  // Dialog fallback to mod.open when openOverlay is unavailable
  const events2 = [];
  const host2 = {
    closeOverlay: (id) => events2.push(["closeOverlay", id]),
    run: (cmd, args) => events2.push(["run", cmd, args]),
  };
  const res2 = launchFullEditor(host2, {
    mode: "dialog",
    replaceOverlayId: "arbor-settings-2",
  });
  assert.equal(res2.launched, true);
  assert.deepEqual(events2, [
    ["closeOverlay", "arbor-settings-2"],
    ["run", "mod.open", { name: "status-bar-editor" }],
  ]);

  // Tab launch via tab.new
  const events3 = [];
  const host3 = {
    closeOverlay: (id) => events3.push(["closeOverlay", id]),
    run: (cmd, args) => events3.push(["run", cmd, args]),
  };
  const res3 = launchFullEditor(host3, {
    mode: "tab",
    machine: "devbox",
    action: "snapshots",
    replaceOverlayId: "arbor-settings-3",
  });
  assert.equal(res3.launched, true);
  assert.deepEqual(events3, [
    ["closeOverlay", "arbor-settings-3"],
    [
      "run",
      "tab.new",
      {
        mod: "status-bar-editor",
        props: { initialMachine: "devbox", initialAction: "snapshots" },
      },
    ],
  ]);

  // Missing host capabilities returns launched: false and does not close overlay
  const events4 = [];
  const res4 = launchFullEditor(
    { closeOverlay: (id) => events4.push(id) },
    { mode: "dialog", replaceOverlayId: "keep-open" }
  );
  assert.equal(res4.launched, false);
  assert.deepEqual(events4, []);
});

test("projectSettingsEntryState handles hydrating, mixed states, conflict/error details, remote offline, and snapshots", () => {
  // 1. Pre-hydration / hydrating state
  const checking = projectSettingsEntryState({
    hydrated: false,
    hydrating: true,
    snapshots: [],
  });
  assert.equal(checking.host.isLocal, true);
  assert.equal(checking.host.label, LOCAL_MACHINE_LABEL);
  assert.equal(checking.host.tone, "muted");
  assert.equal(checking.summary, "Checking targets…");
  assert.equal(checking.canApply, false);
  assert.equal(checking.snapshots.count, 0);
  assert.equal(checking.snapshots.label, "No snapshots yet");
  assert.equal(checking.targets.length, TARGET_DEFINITIONS.length);
  for (const target of checking.targets) {
    assert.equal(target.badgeLabel, "Checking…");
    assert.equal(target.badgeTone, "muted");
  }

  // 2. Local hydrated mixed adoption states + conflict + error details
  const mixed = projectSettingsEntryState({
    hydrated: true,
    hydrating: false,
    homeDir: "/Users/alice",
    inspections: {
      claude: { adoptionState: "managed", configPath: "/Users/alice/.claude/settings.json" },
      antigravity: { adoptionState: "external", configPath: "/Users/alice/.gemini/antigravity-cli/settings.json" },
      codex: { adoptionState: "error", error: "Malformed [tui] table" },
      pi: { adoptionState: "conflict", competingExtensions: ["other-footer.js"] },
    },
    snapshots: [{ id: "s1" }],
  });
  assert.equal(mixed.summary, "1 error · 1 conflict · 1 external · 1 managed");
  assert.equal(mixed.canApply, true);
  assert.equal(mixed.snapshots.count, 1);
  assert.equal(mixed.snapshots.label, "1 saved");

  const byId = Object.fromEntries(mixed.targets.map((t) => [t.id, t]));
  assert.equal(byId.claude.badgeLabel, "Managed");
  assert.equal(byId.claude.badgeTone, adoptionStateTone("managed"));
  assert.equal(byId.claude.detail, "~/.claude/settings.json");

  assert.equal(byId.antigravity.badgeLabel, "External");
  assert.equal(byId.antigravity.badgeTone, adoptionStateTone("external"));
  assert.equal(byId.antigravity.detail, "~/.gemini/antigravity-cli/settings.json");

  assert.equal(byId.codex.badgeLabel, "Error");
  assert.equal(byId.codex.badgeTone, adoptionStateTone("error"));
  assert.equal(byId.codex.detail, "Malformed [tui] table");

  assert.equal(byId.pi.badgeLabel, "Conflict");
  assert.equal(byId.pi.badgeTone, adoptionStateTone("conflict"));
  assert.match(byId.pi.detail, /other-footer\.js/);

  // 3. Multi-machine remote offline / needs_login gates canApply and builds host pills
  const remoteNeedsLogin = projectSettingsEntryState({
    hydrated: true,
    hydrating: false,
    machines: [
      { id: null, isLocal: true, label: LOCAL_MACHINE_LABEL, state: "connected" },
      { id: "devbox", isLocal: false, label: "devbox", state: "needs_login", why: "SSH auth expired" },
    ],
    activeMachine: "devbox",
    machineStatus: "needs_login",
    machineError: "Run hc machine login devbox",
    snapshots: [{ id: "s1" }, { id: "s2" }, { id: "s3" }],
  });
  assert.equal(remoteNeedsLogin.host.isLocal, false);
  assert.equal(remoteNeedsLogin.host.ready, false);
  assert.equal(remoteNeedsLogin.host.tone, "warn");
  assert.equal(remoteNeedsLogin.summary, "Needs SSH login");
  assert.equal(remoteNeedsLogin.canApply, false);
  assert.equal(remoteNeedsLogin.snapshots.label, "3 saved");
  assert.equal(remoteNeedsLogin.hosts.length, 2);
  assert.equal(remoteNeedsLogin.hosts[0].selected, false);
  assert.equal(remoteNeedsLogin.hosts[1].selected, true);

  const remoteUnreachable = projectSettingsEntryState({
    hydrated: true,
    hydrating: false,
    machines: [
      { id: null, isLocal: true, label: LOCAL_MACHINE_LABEL, state: "connected" },
      { id: "prod", isLocal: false, label: "prod", state: "unreachable" },
    ],
    activeMachine: "prod",
    machineStatus: "unreachable",
  });
  assert.equal(remoteUnreachable.host.tone, "error");
  assert.equal(remoteUnreachable.summary, "Unreachable");
  assert.equal(remoteUnreachable.canApply, false);
});

test("View hygiene: line caps, embedded runtime guards, scroll cleanup, and zero attention tokens", async () => {
  const mainSrc = await fs.readFile(path.join(MOD_DIR, "main.js"), "utf8");
  const entryViewSrc = await fs.readFile(path.join(MOD_DIR, "settings-entry-view.js"), "utf8");

  const mainLines = mainSrc.split("\n").length;
  const entryViewLines = entryViewSrc.split("\n").length;
  assert.ok(mainLines <= 800, `main.js must stay <= 800 lines (got ${mainLines})`);
  assert.ok(entryViewLines <= 320, `settings-entry-view.js must stay <= 320 lines (got ${entryViewLines})`);

  // Embedded mode must guard focusHandle.focus() and herdr.nextCommand()
  assert.match(mainSrc, /if\s*\(\s*!this\.isEmbeddedSettings\s*&&\s*this\.getOverlayId\(\)\s*\)/);
  assert.match(mainSrc, /if\s*\(\s*!this\.isEmbeddedSettings\s*\)\s*\{\s*cx\.spawn\(async\s*\(cx\)\s*=>\s*\{[\s\S]*?herdr\.nextCommand\(\)/);

  // settingsEntryScroll must be released in close()
  assert.match(mainSrc, /async\s+close\(_cx\)\s*\{[\s\S]*?this\.settingsEntryScroll\?\.release\?\.\(\)/);

  // Zero attention colors (t.working / t.blocked / t.done) in settings-entry-view.js
  assert.doesNotMatch(entryViewSrc, /\bt\.(?:working|blocked|done)\b/);
});
