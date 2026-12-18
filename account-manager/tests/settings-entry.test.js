// The Arbor Settings entry (arbor ADR 0017): the manifest block Arbor reads
// from mod.json, and how the panel frames itself when Arbor embeds it.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePanelShell } from "../mods/account-manager/core/view-helpers.js";
import { createPanelSessionHarness } from "./helpers/panel-session-harness.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST = path.resolve(__dirname, "../mods/account-manager/mod.json");
const RESERVED_ARBOR_SETTINGS_TABS = new Set(["general", "canopy", "bars", "shortcuts"]);

test("mod.json declares an Arbor Settings tab after Auto Resume and Status Bar", () => {
  const ext = JSON.parse(fs.readFileSync(MANIFEST, "utf8")).arborSettings;
  assert.ok(ext && typeof ext === "object" && !Array.isArray(ext));
  assert.equal(ext.id, "account-manager");
  assert.ok(!RESERVED_ARBOR_SETTINGS_TABS.has(ext.id.toLowerCase()));
  assert.equal(ext.title, "Accounts");
  assert.equal(ext.order, 70);
  assert.deepEqual(Object.keys(ext.titles).sort(), ["de", "es", "fr", "ja", "ko", "zh-CN", "zh-TW"]);
  for (const [code, title] of Object.entries(ext.titles)) {
    assert.ok(typeof title === "string" && title.trim().length > 0, `titles.${code}`);
  }
});

test("embedded in Arbor Settings, the panel drops its own frame and never closes Arbor's dialog", () => {
  const props = { embedded: true, overlayMode: "arbor-settings-tab", overlay: "ov-1" };
  const shell = resolvePanelShell(props);
  assert.deepEqual(shell, { embedded: true, outerFrame: false, background: "popover", pad: 16, escapeOverlayId: null });
  const h = createPanelSessionHarness({ props });
  assert.equal(h.session.handleEscape(h.cx).kind, "none");
  assert.deepEqual(h.closedOverlays, []);
});

test("standalone surfaces keep their frame; a dialog closes on Escape", () => {
  assert.deepEqual(resolvePanelShell({ overlay: "ov-2" }), { embedded: false, outerFrame: true, background: "background", pad: 16, escapeOverlayId: "ov-2" });
  const dialog = createPanelSessionHarness({ props: { overlay: "ov-2" } });
  assert.equal(dialog.session.handleEscape(dialog.cx).kind, "close_overlay");
  assert.deepEqual(dialog.closedOverlays, ["ov-2"]);
  assert.deepEqual(resolvePanelShell({}), { embedded: false, outerFrame: true, background: "background", pad: 12, escapeOverlayId: null });
  assert.deepEqual(resolvePanelShell(undefined), { embedded: false, outerFrame: true, background: "background", pad: 12, escapeOverlayId: null });
});
