import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arborDir = path.resolve(__dirname, "..");

function findNode(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

describe("Arbor layout & mod hygiene contracts", () => {
  it("preserves frameless chrome, host theme inheritance (ADR 0003), split veil, and canonical slot IDs", () => {
    const layout = JSON.parse(
      fs.readFileSync(path.join(arborDir, "layouts", "arbor.json"), "utf8"),
    );

    assert.equal(layout.movable, false);
    assert.equal(layout.preview, "layouts/arbor.svg");
    const previewSvgPath = path.join(arborDir, layout.preview);
    assert.equal(fs.existsSync(previewSvgPath), true, "layout preview SVG must exist");
    const previewSvg = fs.readFileSync(previewSvgPath, "utf8");
    assert.match(previewSvg, /<svg\b[^>]*viewBox="0 0 216 124"/);
    assert.equal(layout.titlebar, "none");
    assert.equal(layout.toast, "arbor-toast");
    assert.deepEqual(layout.traffic_lights, [12, 16]);
    assert.equal(layout.background, "canvas");
    assert.deepEqual(layout.divider, { width: 1, color: "border", hover: "accent" });

    // ADR 0003: root theme/font overrides must stay unset
    for (const forbidden of ["theme", "colors", "font", "font_size", "ui_font"]) {
      assert.equal(forbidden in layout, false, `root layout must not set "${forbidden}"`);
    }

    const sidebar = findNode(layout, "sidebar");
    assert.equal(sidebar.size.px, 272);
    assert.equal(sidebar.min, 44);
    assert.equal(sidebar.max, 480);
    assert.equal(findNode(sidebar, "arbor-sidebar").content.mod, "arbor-sidebar");

    const tabs = findNode(layout, "tabs");
    assert.equal(tabs.size.px, 38);
    assert.equal(tabs.content.mod, "arbor-dock");

    const main = findNode(layout, "main");
    assert.equal(main.background, "canvas");
    assert.equal(main.content.pane.gap, 8);
    assert.equal("radius" in main.content.pane, false);
    assert.deepEqual(main.content.pane.corners, { radii: [10, 10, 10, 10], outside: "canvas" });
    assert.equal(main.content.pane.lone, true);
    assert.equal(main.content.pane.focus_lone, false);
    assert.equal(main.content.pane.veil, 0.18);
    assert.equal(main.content.pane.header.height, 30);
    assert.equal(main.content.pane.header.program_background, true);
    assert.equal(main.content.pane.header.content.mod, "arbor-pane");

    const workBody = findNode(layout, "work-body");
    assert.equal(workBody.padding, 8);
    const sheet = findNode(workBody, "sheet");
    assert.ok(sheet, "work-body must contain sheet wrapper");
    assert.equal(sheet.gap, 8);
    assert.equal(Array.isArray(workBody.floating), true);
    const toastHost = workBody.floating.find((f) => f.id === "arbor-toast-host");
    assert.ok(toastHost, "work-body must mount bottom-end arbor-toast-host floating anchor");
    assert.equal(toastHost.edge, "bottom");
    assert.equal(toastHost.align, "end");
    assert.deepEqual(toastHost.content, { mod: "arbor-toast", props: { mode: "host" } });

    const panel = findNode(layout, "panel");
    assert.equal(panel.hidden, true);
    assert.equal(panel.size.px, 368);
    assert.equal(panel.background, "background");
    assert.deepEqual(panel.corners, { radii: [10, 10, 10, 10], outside: "canvas" });
    assert.equal(findNode(panel, "panel-body").active, "files");
    assert.deepEqual(findNode(panel, "files").content, { mod: "files", props: { bare: true } });
    assert.deepEqual(findNode(panel, "changes").content, { mod: "changes", props: { bare: true } });

    const status = findNode(layout, "status");
    assert.equal(status.size.px, 28);
    assert.equal(status.content.mod, "arbor-status");
  });

  it("keeps each mod strictly self-contained (zero cross-mod ../ imports) and check-safe", () => {
    for (const modName of ["arbor-sidebar", "arbor-dock", "arbor-toast", "arbor-pane", "arbor-status"]) {
      const modRoot = path.join(arborDir, "mods", modName);
      const manifest = JSON.parse(fs.readFileSync(path.join(modRoot, "mod.json"), "utf8"));
      assert.equal(manifest.place, "none");

      const mainJs = fs.readFileSync(path.join(modRoot, "main.js"), "utf8");
      assert.match(
        mainJs,
        /if\s*\(\s*herdr\.checking\?\.\(\)\s*\|\|\s*!herdr\.window\(\)\s*\)\s*return;/,
        `${modName}/main.js must guard init() side effects for headless check`,
      );
      assert.match(
        mainJs,
        /async\s+close\s*\(/,
        `${modName}/main.js must implement bounded async close()`,
      );

      // Verify no JS file inside the mod imports outside its own mod folder
      const stack = [modRoot];
      while (stack.length) {
        const dir = stack.pop();
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            stack.push(full);
          } else if (entry.name.endsWith(".js")) {
            const src = fs.readFileSync(full, "utf8");
            for (const match of src.matchAll(/from\s+["']([^"']+)["']/g)) {
              const spec = match[1];
              if (spec.startsWith(".")) {
                const resolved = path.resolve(dir, spec);
                assert.equal(
                  resolved.startsWith(modRoot + path.sep),
                  true,
                  `Import "${spec}" in ${path.relative(arborDir, full)} escapes ${modName}/`,
                );
              }
            }
          }
        }
      }
    }
  });

  it("keeps all mirrored pure modules byte-for-byte identical across mods, enforces static arbor-pane chips, and caps extracted/Canopy views at <= 800 lines", () => {
    const readMod = (mod, ...rel) => fs.readFileSync(path.join(arborDir, "mods", mod, ...rel), "utf8");

    const sidebarSchema = readMod("arbor-sidebar", "core", "canopy-schema.js");
    assert.equal(readMod("arbor-pane", "core", "canopy-schema.js"), sidebarSchema);
    assert.equal(readMod("arbor-status", "core", "canopy-schema.js"), sidebarSchema);

    assert.equal(
      readMod("arbor-pane", "core", "telemetry-hub.js"),
      readMod("arbor-status", "core", "telemetry-hub.js"),
    );
    assert.equal(
      readMod("arbor-pane", "core", "telemetry-row.js"),
      readMod("arbor-status", "core", "telemetry-row.js"),
    );
    assert.equal(
      readMod("arbor-pane", "core", "session-collector.js"),
      readMod("arbor-status", "core", "session-collector.js"),
    );
    assert.equal(
      readMod("arbor-pane", "core", "account-usage-collector.js"),
      readMod("arbor-status", "core", "account-usage-collector.js"),
    );
    assert.equal(
      readMod("arbor-pane", "core", "machine-collector.js"),
      readMod("arbor-status", "core", "machine-collector.js"),
    );
    const sidebarTranscripts = readMod("arbor-sidebar", "core", "agent-transcripts.js");
    for (const mod of ["arbor-toast", "arbor-pane", "arbor-status"]) {
      assert.equal(readMod(mod, "core", "agent-transcripts.js"), sidebarTranscripts, `${mod} agent-transcripts.js drifted`);
    }
    assert.equal(
      readMod("arbor-sidebar", "core", "system-chrome.js"),
      readMod("arbor-status", "core", "system-chrome.js"),
    );

    // Host health & >=85% meters must not reuse agent attention tokens or Ready status dot
    const statusMain = readMod("arbor-status", "main.js");
    const machinePopup = readMod("arbor-status", "machine-summary-popup.js");
    const accountUsagePopup = readMod("arbor-status", "account-usage-popup.js");
    const paneChips = readMod("arbor-pane", "pane-chips.js");
    const hostBlock = statusMain.slice(
      statusMain.indexOf('if (chip.kind === "host")'),
      statusMain.indexOf('if (chip.kind === "cpu_ram")'),
    );
    const paneHostBlock = paneChips.slice(
      paneChips.indexOf('if (chip.kind === "host")'),
      paneChips.indexOf('if (chip.kind === "agents")'),
    );
    assert.equal(/\bt\.(working|blocked|done)\b/.test(hostBlock), false, "host health chip must not use agent attention tokens");
    assert.equal(/\bt\.(working|blocked|done)\b/.test(paneHostBlock), false, "pane host health chip must not use agent attention tokens");
    assert.equal(/card\.health === "unavailable"[\s\S]{0,40}t\.blocked/.test(machinePopup), false, "machine card offline health must not use t.blocked");
    assert.equal(/size\(6\)\.rounded\(3\).*bg\(readyColor\)/.test(machinePopup), false, "machine card Ready label must not render 6px status dot");
    assert.equal(/chip\.critical\s*\?\s*t\.working/.test(paneChips), false, "pane critical context meter must not reuse t.working");
    assert.equal(/chip\.critical\s*\?\s*t\.working/.test(statusMain), false, "status critical meters must not reuse t.working");
    assert.equal(/(?:critical|memCritical)\s*\?\s*t\.working/.test(machinePopup), false, "machine summary critical RAM must not reuse t.working");
    assert.equal(/\bt\.(working|blocked|done)\b/.test(accountUsagePopup), false, "account usage popup must not reuse live agent attention tokens");

    const sidebarAccent = readMod("arbor-sidebar", "core", "accent.js");
    assert.equal(readMod("arbor-dock", "core", "accent.js"), sidebarAccent);
    assert.equal(readMod("arbor-toast", "core", "accent.js"), sidebarAccent);
    assert.equal(
      readMod("arbor-dock", "core", "pin-store.js"),
      readMod("arbor-sidebar", "core", "pin-store.js"),
      "arbor-dock/core/pin-store.js must be byte-for-byte identical to arbor-sidebar/core/pin-store.js",
    );

    for (const rel of [
      ["core", "i18n.js"],
      ["core", "locales", "en.js"],
      ["core", "locales", "zh-CN.js"],
      ["core", "locales", "zh-TW.js"],
      ["core", "locales", "ja.js"],
      ["core", "locales", "ko.js"],
      ["core", "locales", "es.js"],
      ["core", "locales", "fr.js"],
      ["core", "locales", "de.js"],
    ]) {
      const canonical = readMod("arbor-sidebar", ...rel);
      for (const mod of ["arbor-dock", "arbor-pane", "arbor-status", "arbor-toast"]) {
        assert.equal(
          readMod(mod, ...rel),
          canonical,
          `${mod}/${rel.join("/")} must be byte-for-byte identical to arbor-sidebar/${rel.join("/")}`,
        );
      }
    }

    const chipStart = paneChips.indexOf("export function renderStaticPaneChip(");
    const chipEnd = paneChips.indexOf("export function renderPaneChip(");
    assert.ok(chipStart >= 0 && chipEnd > chipStart);
    const chipFn = paneChips.slice(chipStart, chipEnd);
    assert.equal(/\bon_click\b|\bon_mouse_down\b|\bon_hover\b|\bPopup\b|\bopenOverlay\b/.test(chipFn), false);

    // Every Canopy and extracted GPUI view module must stay <= 800 lines (CONTRIBUTING.md §4.1)
    const viewFiles = [
      ["arbor-dock", "main.js"],
      ["arbor-dock", "pill-view.js"],
      ["arbor-dock", "drop-preview.js"],
      ["arbor-pane", "main.js"],
      ["arbor-pane", "pane-chips.js"],
      ["arbor-status", "main.js"],
      ["arbor-status", "machine-summary-popup.js"],
      ["arbor-status", "account-usage-popup.js"],
      ["arbor-sidebar", "main.js"],
      ["arbor-sidebar", "overlays.js"],
      ["arbor-sidebar", "settings-dialog.js"],
      ["arbor-status", "settings-canopy.js"],
      ["arbor-status", "composer-view.js"],
      ["arbor-sidebar", "session-rows.js"],
      ["arbor-sidebar", "child-terminal-rows.js"],
      ["arbor-sidebar", "row-chrome.js"],
      ["arbor-sidebar", "session-rename-view.js"],
      ["arbor-sidebar", "switcher-dialog.js"],
      ["arbor-sidebar", "narrow-rail.js"],
      ["arbor-sidebar", "sidebar-tree.js"],
      ["arbor-sidebar", "sidebar-inbox.js"],
      ["arbor-toast", "main.js"],
      ["arbor-toast", "toast-cards.js"],
      ["arbor-toast", "peek-header.js"],
      ["arbor-toast", "peek-body.js"],
      ["arbor-toast", "peek-body-session.js"],
    ];
    for (const [mod, file] of viewFiles) {
      const lines = readMod(mod, file).split("\n").length;
      assert.equal(lines <= 800, true, `${mod}/${file} is ${lines} lines (must be <= 800)`);
    }
  });
});
