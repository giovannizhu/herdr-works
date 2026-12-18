// Mod manifest, theme-token exclusion, GPUI view modularity, and cold-start
// contract invariants for `account-manager/mods/account-manager/`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const modRoot = fileURLToPath(new URL("../mods/account-manager/", import.meta.url));

function walkJs(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkJs(full));
    } else if (name.endsWith(".js")) {
      out.push(full);
    }
  }
  return out.sort();
}

function stripComments(src) {
  return src.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
}

test("mod.json declares 320px right panel, 560x80% dialog overlay, and all four palette commands", () => {
  const manifest = JSON.parse(readFileSync(join(modRoot, "mod.json"), "utf8"));
  assert.equal(manifest.place, "right");
  assert.equal(manifest.size, 320);
  assert.deepEqual(manifest.overlay, { kind: "dialog", width: 560, height: 0.8 });

  const byCommand = new Map(manifest.palette.map((p) => [`${p.command}:${JSON.stringify(p.args ?? null)}`, p]));
  assert.ok(byCommand.has('mod.open:{"name":"account-manager"}'), "palette includes mod.open");
  assert.ok(byCommand.has('tab.new:{"mod":"account-manager"}'), "palette includes tab.new");
  assert.ok(byCommand.has("account-manager.refresh:null"), "palette includes refresh command");
  assert.ok(byCommand.has("account-manager.routing:null"), "palette includes routing command");
});

test("Account Manager mod NEVER uses agent attention tokens (working/blocked/done) anywhere", () => {
  const files = walkJs(modRoot);
  assert.ok(files.length >= 6, "expected main.js, views/*, and core/* modules");

  const forbiddenTokenRe = /\b(?:t|theme|colors)\??\.(?:working|blocked|done)\b/;
  for (const file of files) {
    const rel = file.slice(modRoot.length);
    const stripped = stripComments(readFileSync(file, "utf8"));
    assert.doesNotMatch(
      stripped,
      forbiddenTokenRe,
      `${rel} must not use theme().working, theme().blocked, or theme().done (CONTRIBUTING.md §4.3)`,
    );
  }
});

test("every GPUI view file stays <= 800 lines and core/ modules have zero GPUI or herdr imports", () => {
  const files = walkJs(modRoot);
  const runtimeImportRe = /(?:import\s+(?:[^"']*?\s+from\s+)?|export\s+[^"']*?\s+from\s+|import\s*\(\s*)["'](gpui-kit|gpui-base|herdr)["']/;

  for (const file of files) {
    const rel = file.slice(modRoot.length);
    const src = readFileSync(file, "utf8");
    const stripped = stripComments(src);

    if (rel.startsWith("core/")) {
      assert.doesNotMatch(stripped, runtimeImportRe, `${rel} must remain GPUI-free`);
    } else {
      const lines = src.split("\n").length;
      assert.ok(lines <= 800, `${rel} has ${lines} lines (cap 800)`);
    }
  }
});

test("Account Manager mod never passes --force to herdr-accounts remove", () => {
  for (const file of walkJs(modRoot)) {
    const rel = file.slice(modRoot.length);
    const stripped = stripComments(readFileSync(file, "utf8"));
    assert.doesNotMatch(stripped, /["']--force["']/, `${rel} must NEVER pass --force to herdr-accounts remove`);
  }
});

test("Account Manager binds Escape key contexts across panel root, floating Popups, and profile input", () => {
  const mainSrc = stripComments(readFileSync(join(modRoot, "main.js"), "utf8"));
  const headerSrc = stripComments(readFileSync(join(modRoot, "views/header.js"), "utf8"));
  const endpointSrc = stripComments(readFileSync(join(modRoot, "views/endpoint-view.js"), "utf8"));
  const linkEditorSrc = stripComments(readFileSync(join(modRoot, "views/link-override-editor.js"), "utf8"));
  const accountsSrc = stripComments(readFileSync(join(modRoot, "views/accounts-view.js"), "utf8"));

  assert.match(mainSrc, /panelKeyBindings\(\)/);
  assert.match(mainSrc, /\.key_context\(PANEL_KEY_CONTEXT\)/);
  assert.match(mainSrc, /\.on_action\(PANEL_ACTIONS\.escape,\s*\(_e,\s*\w+\)\s*=>/);

  for (const [name, src] of [
    ["views/header.js", headerSrc],
    ["views/endpoint-view.js", endpointSrc],
    ["views/link-override-editor.js", linkEditorSrc],
  ]) {
    assert.match(src, /\.key_context\(POPUP_KEY_CONTEXT\)/, `${name} must declare POPUP_KEY_CONTEXT`);
    assert.match(
      src,
      /\.on_action\(PANEL_ACTIONS\.escapePopup,\s*\(_e,\s*\w+\)\s*=>\s*actions\.handleEscape\(\w+\)\)/,
      `${name} must route Escape action to actions.handleEscape`,
    );
    assert.match(src, /\.track_focus\(/, `${name} must track focus on its floating Popup container`);
  }

  assert.match(accountsSrc, /\.key_context\(PROFILE_INPUT_KEY_CONTEXT\)/);
  assert.match(accountsSrc, /\.on_action\(PROFILE_INPUT_ACTIONS\.escape,\s*\(_e,\s*\w+\)\s*=>\s*actions\.handleEscape\(\w+\)\)/);
});
