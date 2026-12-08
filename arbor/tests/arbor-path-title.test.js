import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { cleanTitleSnippet, expandPathVariants, normalizePath, titlesMatchFuzzy } from "../mods/arbor-sidebar/core/path-title.js";

describe("path-title — paths", () => {
  it("normalizes separators, repeated slashes and a trailing slash", () => {
    assert.equal(normalizePath("/Users//a///repo/"), "/Users/a/repo");
    assert.equal(normalizePath("C:\\Users\\a\\repo"), "C:/Users/a/repo");
    assert.equal(normalizePath("/"), "/");
    assert.equal(normalizePath("   "), "");
    assert.equal(normalizePath(null), "");
  });

  it("expands macOS /private symlink twins", () => {
    assert.deepEqual(expandPathVariants("/tmp/w/"), ["/tmp/w", "/private/tmp/w"]);
    assert.deepEqual(expandPathVariants("/private/var/x"), ["/private/var/x", "/var/x"]);
    assert.deepEqual(expandPathVariants("/Users/a/repo"), ["/Users/a/repo"]);
    assert.deepEqual(expandPathVariants(""), []);
  });
});

describe("path-title — titles", () => {
  it("matches truncated titles fuzzily, never short ones", () => {
    assert.equal(titlesMatchFuzzy("Fix the login bug in…", "fix the login bug in auth"), true);
    assert.equal(titlesMatchFuzzy("Fix  the login bug", "fix the login bug"), true);
    assert.equal(titlesMatchFuzzy("Fix", "Fix the login bug"), false);
    assert.equal(titlesMatchFuzzy("", "anything"), false);
  });

  it("folds a title snippet to one line and cuts it with an ellipsis", () => {
    assert.equal(cleanTitleSnippet("  Fix\n the   bug "), "Fix the bug");
    assert.equal(cleanTitleSnippet("   "), "");
    assert.equal(cleanTitleSnippet(42), "");
    const cut = cleanTitleSnippet("x".repeat(200), 20);
    assert.equal(cut.length, 20);
    assert.ok(cut.endsWith("…"));
  });
});
