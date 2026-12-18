import test from "node:test";
import assert from "node:assert/strict";

import {
  parseTuiStatusLine,
  patchTuiStatusLine,
  removeTuiStatusLine,
} from "../mods/status-bar-editor/core/toml-patch.js";

test("toml-patch creates [tui] cleanly when config.toml is missing or empty", () => {
  const parsedNull = parseTuiStatusLine(null);
  assert.equal(parsedNull.hasTuiTable, false);
  assert.equal(parsedNull.statusLine, null);
  assert.equal(parsedNull.useColors, null);
  assert.equal(parsedNull.hasStatusLineProvider, false);
  assert.equal(parsedNull.error, null);

  const created = patchTuiStatusLine(null, {
    items: ["model-with-reasoning", "current-dir", "thread-name"],
    useColors: true,
  });
  const reparsed = parseTuiStatusLine(created);
  assert.equal(reparsed.error, null);
  assert.equal(reparsed.hasTuiTable, true);
  assert.deepEqual(reparsed.statusLine, ["model-with-reasoning", "current-dir", "thread-name"]);
  assert.equal(reparsed.useColors, true);

  // Round-trip idempotency
  const patchedAgain = patchTuiStatusLine(created, {
    items: ["model-with-reasoning", "current-dir", "thread-name"],
    useColors: true,
  });
  assert.equal(patchedAgain, created);
});

test("toml-patch appends [tui] at EOF without modifying top-level keys, comments, [mcp_servers.*], or [profiles.*]", () => {
  const original = [
    '# Global Codex configuration',
    'model = "gpt-5.4"',
    'approval_policy = "on-request" # keep inline comment',
    '',
    '[mcp_servers.docs]',
    'command = "npx"',
    'args = ["-y", "docs-mcp"]',
    '',
    '[profiles.fast]',
    'model = "gpt-5.4-mini"',
    '',
    '[tui.notifications]',
    'enabled = true',
    '',
  ].join("\n");

  const parsed = parseTuiStatusLine(original);
  assert.equal(parsed.hasTuiTable, false);
  assert.equal(parsed.hasStatusLineKey, false);
  assert.equal(parsed.hasUseColorsKey, false);

  const patched = patchTuiStatusLine(original, {
    items: ["model-with-reasoning", "current-dir", "git-branch"],
    useColors: false,
  });

  // Original content must remain byte-for-byte intact as prefix
  assert.ok(patched.startsWith(original));

  const reparsed = parseTuiStatusLine(patched);
  assert.equal(reparsed.error, null);
  assert.equal(reparsed.hasTuiTable, true);
  assert.deepEqual(reparsed.statusLine, ["model-with-reasoning", "current-dir", "git-branch"]);
  assert.equal(reparsed.useColors, false);
  assert.ok(patched.includes("[tui.notifications]\nenabled = true"));
});

test("toml-patch handles multiline arrays, inline comments, literal strings, sibling/nested tables, and preserves status_line_provider byte-for-byte", () => {
  const original = [
    '# Top comment',
    'model = "o3"',
    '',
    '[tui] # TUI section comment',
    '# Keep this comment above status_line',
    'theme = "dark"',
    'status_line = [',
    '  "model-name", # legacy alias comment',
    "  'project-root', # single-quoted literal",
    '  "context-usage",',
    '] # keep array comment',
    '# Keep this comment between keys',
    'status_line_use_colors = false # user comment',
    'status_line_provider = { server = "my-mcp", tool = "render_bar" } # must not touch',
    'animations = true',
    '',
    '[tui.extra]',
    'status_line = ["should-not-be-touched"]',
    '',
    '[[rules]]',
    'name = "keep-me"',
    '',
  ].join("\n");

  const parsed = parseTuiStatusLine(original);
  assert.equal(parsed.error, null);
  assert.equal(parsed.hasTuiTable, true);
  assert.deepEqual(parsed.statusLine, ["model-name", "project-root", "context-usage"]);
  assert.equal(parsed.useColors, false);
  assert.equal(parsed.hasStatusLineProvider, true);
  assert.ok(parsed.statusLineProvider.includes("my-mcp"));

  const patched = patchTuiStatusLine(original, {
    items: ["model", "project-name", "context-used", "git-branch", "five-hour-limit"],
    useColors: true,
  });

  // Every unrelated comment, key, provider, and sibling/nested table survives untouched
  assert.ok(patched.includes("# Top comment\nmodel = \"o3\""));
  assert.ok(patched.includes("[tui] # TUI section comment"));
  assert.ok(patched.includes("# Keep this comment above status_line\ntheme = \"dark\""));
  assert.ok(patched.includes("# Keep this comment between keys"));
  assert.ok(patched.includes('status_line_provider = { server = "my-mcp", tool = "render_bar" } # must not touch'));
  assert.ok(patched.includes("animations = true"));
  assert.ok(patched.includes('[tui.extra]\nstatus_line = ["should-not-be-touched"]'));
  assert.ok(patched.includes('[[rules]]\nname = "keep-me"'));
  assert.ok(patched.includes("status_line_use_colors = true # user comment"));

  const reparsed = parseTuiStatusLine(patched);
  assert.equal(reparsed.error, null);
  assert.deepEqual(reparsed.statusLine, ["model", "project-name", "context-used", "git-branch", "five-hour-limit"]);
  assert.equal(reparsed.useColors, true);
  assert.equal(reparsed.hasStatusLineProvider, true);

  // Idempotent on second patch
  assert.equal(
    patchTuiStatusLine(patched, {
      items: ["model", "project-name", "context-used", "git-branch", "five-hour-limit"],
      useColors: true,
    }),
    patched
  );
});

test("toml-patch supports empty status_line = [], [tui.status_line_provider] subtable detection, CRLF preservation, and Reset removal", () => {
  const original = [
    "[tui]",
    "theme = \"nord\"",
    "status_line = []",
    "status_line_use_colors = true",
    "",
    "[tui.status_line_provider]",
    'server = "custom-bar"',
    'tool = "status"',
    "",
  ].join("\r\n");

  const parsed = parseTuiStatusLine(original);
  assert.equal(parsed.error, null);
  assert.deepEqual(parsed.statusLine, []);
  assert.equal(parsed.hasStatusLineKey, true);
  assert.equal(parsed.useColors, true);
  assert.equal(parsed.hasStatusLineProvider, true);

  const patched = patchTuiStatusLine(original, {
    items: [],
    useColors: false,
  });
  assert.ok(patched.includes("\r\n"));
  assert.ok(patched.includes("status_line = []\r\n"));
  assert.ok(patched.includes("status_line_use_colors = false\r\n"));
  assert.ok(patched.includes('[tui.status_line_provider]\r\nserver = "custom-bar"\r\ntool = "status"'));

  const reset = removeTuiStatusLine(patched);
  const afterReset = parseTuiStatusLine(reset);
  assert.equal(afterReset.error, null);
  assert.equal(afterReset.hasStatusLineKey, false);
  assert.equal(afterReset.hasUseColorsKey, false);
  assert.equal(afterReset.hasStatusLineProvider, true);
  assert.ok(reset.includes('theme = "nord"'));
  assert.ok(reset.includes('[tui.status_line_provider]\r\nserver = "custom-bar"'));
});

test("toml-patch inserts missing keys into existing [tui] with multiline strings and preserves sibling tables", () => {
  const original = [
    "[tui]",
    'banner = """',
    "[not-a-table]",
    '"""',
    'theme = "graphite"',
    "",
    "[profiles.work]",
    'model = "gpt-5.4"',
    "",
  ].join("\n");

  const parsed = parseTuiStatusLine(original);
  assert.equal(parsed.error, null);
  assert.equal(parsed.hasTuiTable, true);
  assert.equal(parsed.hasStatusLineKey, false);
  assert.equal(parsed.hasUseColorsKey, false);

  const patched = patchTuiStatusLine(original, {
    items: ["model-with-reasoning", "current-dir"],
    useColors: true,
  });

  assert.ok(patched.includes('banner = """\n[not-a-table]\n"""'));
  assert.ok(patched.includes('theme = "graphite"'));
  assert.ok(patched.includes('\n\n[profiles.work]\nmodel = "gpt-5.4"\n'));

  const reparsed = parseTuiStatusLine(patched);
  assert.equal(reparsed.error, null);
  assert.deepEqual(reparsed.statusLine, ["model-with-reasoning", "current-dir"]);
  assert.equal(reparsed.useColors, true);
});

test("toml-patch detects malformed status_line syntax without crashing", () => {
  const brokenArray = "[tui]\nstatus_line = [\n  \"model\"\n";
  const p1 = parseTuiStatusLine(brokenArray);
  assert.ok(p1.error && /unterminated|malformed/i.test(p1.error));

  const wrongType = '[tui]\nstatus_line = "model"\n';
  const p2 = parseTuiStatusLine(wrongType);
  assert.ok(p2.error && /array/i.test(p2.error));

  const badBool = "[tui]\nstatus_line_use_colors = \"yes\"\n";
  const p3 = parseTuiStatusLine(badBool);
  assert.ok(p3.error && /boolean/i.test(p3.error));
});
