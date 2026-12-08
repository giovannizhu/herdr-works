// arbor-pane zero-jitter geometry under the shared visual scale. Literal-free
// sizing is enforced kit-wide by arbor-scale-hygiene.test.js and ink wiring by arbor-scale.test.js;
// this file keeps the pane header's reserved action-slot contract, which snapping padding must
// never change.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const paneDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "mods", "arbor-pane");

describe("arbor-pane header action slots", () => {
  it("sizes header action buttons by the fixed action slot, not by padding around the icon", () => {
    const src = fs.readFileSync(path.join(paneDir, "main.js"), "utf8");
    const start = src.indexOf("renderActionButton(t, id,");
    const body = src.slice(start, src.indexOf("renderNewSessionButton(", start));
    assert.match(body, /\.size\(ACTION_SLOT_PX\)/, "action buttons must occupy exactly ACTION_SLOT_PX");
    assert.match(src, /const ACTION_SLOT_PX = END_PILL_SLOT_PX;/, "the End? pill overlays two action slots");
    assert.match(src, /const ACTION_GAP_PX = END_PILL_SLOT_GAP_PX;/, "and the gap between them");
    assert.match(src, /\.gap\(ACTION_GAP_PX\)/, "the action strip gap must be the pill's ACTION_GAP_PX");
  });
});
