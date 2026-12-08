// Every sidebar tree row kind ends in one trailing column (core/row-geometry.js). The column drifted
// row kind by row kind before (Workspace vs Session; Directory and Branch Group rows
// sat 2px right of both), so this suite pins the shared numbers and rejects literal trailing geometry
// in the row renderers: a new row kind that hand-codes its padding or slot size fails here.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  FOLD_SLOT_PX,
  insetRowPadLeft,
  ROW_TRAILING_PAD_PX,
  TRAILING_SLOT_GAP,
  TRAILING_SLOT_PX,
  treeIndent,
  trailingSlotInset,
} from "../mods/arbor-sidebar/core/row-geometry.js";
import * as sessionRow from "../mods/arbor-sidebar/core/session-row.js";
import { END_PILL_WIDTH_PX } from "../mods/arbor-sidebar/core/confirm-guard.js";

const SIDEBAR_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../mods/arbor-sidebar");
// Files that render tree rows with a trailing column.
const ROW_RENDERERS = ["sidebar-tree.js", "session-rows.js", "child-terminal-rows.js", "row-chrome.js"];

describe("sidebar row geometry", () => {
  it("Session-row slot constants are the shared ones", () => {
    assert.equal(sessionRow.TRAILING_SLOT_PX, TRAILING_SLOT_PX);
    assert.equal(sessionRow.TRAILING_SLOT_GAP, TRAILING_SLOT_GAP);
    // The End? pill covers slots -2 and -1 exactly.
    assert.equal(END_PILL_WIDTH_PX, trailingSlotInset(2) - ROW_TRAILING_PAD_PX);
  });

  it("places trailing slots from the row's right edge", () => {
    assert.equal(trailingSlotInset(1), ROW_TRAILING_PAD_PX + TRAILING_SLOT_PX);
    assert.equal(trailingSlotInset(2), ROW_TRAILING_PAD_PX + 2 * TRAILING_SLOT_PX + TRAILING_SLOT_GAP);
  });

  it("indents Directory Groups and Workspaces by one rule", () => {
    assert.deepEqual([0, 1, 2].map(treeIndent), [4, 12, 20]);
    assert.equal(treeIndent(-1), treeIndent(0));
    assert.ok(FOLD_SLOT_PX > 0);
  });

  it("pads inset Session-family rows so their icon column stays on the tree indent", () => {
    // Session, Split Pane and Child Terminal rows sit 6px in (SPACE.s3 margin), so the pad gives it back.
    assert.equal(insetRowPadLeft(20), 14);
    assert.equal(insetRowPadLeft(12), 6);
    // Never tighter than the tree's base indent.
    assert.equal(insetRowPadLeft(8), 4);
    assert.equal(insetRowPadLeft(0), 4);
  });

  for (const file of ROW_RENDERERS) {
    it(`${file} takes trailing geometry from core/row-geometry.js`, () => {
      const src = fs.readFileSync(path.join(SIDEBAR_DIR, file), "utf8");
      assert.match(src, /from "\.\/core\/row-geometry\.js"/);
      const literalPad = [...src.matchAll(/\.pr\(\s*\d/g)].length;
      assert.equal(literalPad, 0, `${file}: row right padding must be ROW_TRAILING_PAD_PX`);
      const literalSlot = [...src.matchAll(new RegExp(`\\.size\\(\\s*${TRAILING_SLOT_PX}\\s*\\)`, "g"))].length;
      assert.equal(literalSlot, 0, `${file}: trailing cells must be TRAILING_SLOT_PX`);
    });
  }
});
