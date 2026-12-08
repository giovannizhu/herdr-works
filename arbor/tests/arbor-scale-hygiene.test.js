// Shared visual scale contract: every non-test, non-locale Arbor mod source file
// sizes type and rounds corners only through its `core/scale.js` steps (`TYPE`, `RADIUS`), pads,
// margins and gaps only through `SPACE` or named geometry constants, takes the ready green only
// from `readyInk`, and colours disabled text only with `disabledInk`. This kit-wide scan replaces the per-mod migration scans.
//
// Escape hatch: a layout contract that must keep an off-scale font size or radius lives in ONE
// named geometry constant (`const NAME = <literal>`) that is listed in GEOMETRY_CONSTANTS below
// with the reason it cannot be a scale step. Call sites then pass the constant by name. Any
// other literal-valued radius / font-size constant, object key or builder argument fails.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const modsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "mods");

// `<mod>/<file>#<CONSTANT>` -> why this geometry cannot be a scale step. A mirrored file is
// listed once without its mod (`core/<file>#<CONSTANT>`), covering every byte-identical copy.
const GEOMETRY_CONSTANTS = {
  // ADR 0003: Workspace Accent swatches are squares, unlike round status dots. RADIUS.sm (4) on
  // a 6-8px box clamps into a circle, so the swatch keeps a 2px corner.
  "core/accent.js#ACCENT_SWATCH_RADIUS": "square accent swatch (ADR 0003)",
  // ADR 0003: the generic toast's 8px level square must not clamp into a status-dot circle.
  "arbor-toast/toast-cards.js#LEVEL_SQUARE_RADIUS": "square generic-notification level marker (ADR 0003)",
  // The Peek Window is a native Herdr `openOverlay` window frame, not a GPUI element: its corner
  // follows host window chrome, and the composite height estimator is tuned against that frame.
  "arbor-sidebar/core/peek-spec.js#PEEK_WINDOW_RADIUS": "native Peek Window frame corner",
  "arbor-dock/core/peek-spec.js#PEEK_WINDOW_RADIUS": "native Peek Window frame corner",
  "arbor-toast/core/peek-spec.js#PEEK_WINDOW_RADIUS": "native Peek Window frame corner",
  "arbor-pane/core/peek-spec.js#PEEK_WINDOW_RADIUS": "native Peek Window frame corner",
};

// `<mod>/<file>` -> why that file may colour text with a dim alpha other than disabledInk.
// Empty today: every dim-alpha text ink is `disabledInk(theme)`.
const DIM_ALPHA_TEXT_ALLOWED = {};

function listJs(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "locales" || entry.name === "tests" ? [] : listJs(full);
    return entry.name.endsWith(".js") && !entry.name.endsWith(".test.js") ? [full] : [];
  });
}

const SOURCES = listJs(modsDir)
  .filter((full) => !full.endsWith(path.join("core", "scale.js")))
  .map((full) => ({ rel: path.relative(modsDir, full).split(path.sep).join("/"), src: fs.readFileSync(full, "utf8") }));

const lineOf = (src, index) => src.slice(0, index).split("\n").length;
const NONZERO_LITERAL = /(?<![\w.$])(?!0+(?:\.0+)?(?![\d.]))\d+(?:\.\d+)?/;

// Every `.method(args)` call whose (balanced) argument list holds a non-zero numeric literal,
// including ternary branches and arithmetic such as `.text_size(TYPE.md - 1)`.
function literalCalls(methodPattern) {
  const callRe = new RegExp(String.raw`\.(${methodPattern})\(`, "g");
  const hits = [];
  for (const { rel, src } of SOURCES) {
    for (const match of src.matchAll(callRe)) {
      let depth = 1;
      let i = match.index + match[0].length;
      const start = i;
      while (i < src.length && depth > 0) {
        if (src[i] === "(") depth += 1;
        else if (src[i] === ")") depth -= 1;
        i += 1;
      }
      const args = src.slice(start, i - 1);
      if (NONZERO_LITERAL.test(args)) hits.push(`${rel}:${lineOf(src, match.index)}  .${match[1]}(${args})`);
    }
  }
  return hits;
}

const SCALE_NAME = String.raw`\w*(?:radius|text_?size|font_?size)\w*`;

// Object keys and destructuring defaults such as `{ textSize: 12 }` or `radius = 4`.
function literalKeys() {
  const keyRe = new RegExp(String.raw`(?<![\w.$])(${SCALE_NAME})\s*[:=]\s*-?(\d+(?:\.\d+)?)(?![\w.])`, "gi");
  const hits = [];
  for (const { rel, src } of SOURCES) {
    for (const match of src.matchAll(keyRe)) {
      if (Number(match[2]) === 0) continue;
      const before = src.slice(Math.max(0, match.index - 16), match.index);
      if (/\b(?:const|let|var)\s+$/.test(before)) continue; // declarations are checked below
      hits.push(`${rel}:${lineOf(src, match.index)}  ${match[0]}`);
    }
  }
  return hits;
}

// The allow-list key that covers a declaration: its own `<mod>/...` id or its mirrored `core/...` id.
const allowKeyOf = (id) => (id in GEOMETRY_CONSTANTS ? id : id.slice(id.indexOf("/") + 1));

function literalDeclarations() {
  const declRe = new RegExp(String.raw`\b(?:const|let|var)\s+(${SCALE_NAME})\s*=\s*-?(\d+(?:\.\d+)?)\s*;`, "gi");
  const found = [];
  for (const { rel, src } of SOURCES) {
    for (const match of src.matchAll(declRe)) {
      if (Number(match[2]) === 0) continue;
      found.push({ id: `${rel}#${match[1]}`, at: `${rel}:${lineOf(src, match.index)}` });
    }
  }
  return found;
}

describe("Arbor shared visual scale hygiene (kit-wide)", () => {
  it("scans every Arbor mod", () => {
    const mods = new Set(SOURCES.map(({ rel }) => rel.split("/")[0]));
    assert.deepEqual([...mods].sort(), ["arbor-dock", "arbor-pane", "arbor-sidebar", "arbor-status", "arbor-toast"]);
  });

  it("sizes every font through a TYPE step", () => {
    assert.deepEqual(literalCalls("text_size"), []);
  });

  it("rounds every corner through a RADIUS step or a named geometry constant", () => {
    assert.deepEqual(literalCalls("rounded(?:_[a-z]+)*"), []);
  });

  it("pads, spaces and gaps through SPACE steps or named geometry constants", () => {
    assert.deepEqual(literalCalls("[pm][xytblr]?|gap(?:_[xy])?"), []);
  });

  it("passes no literal font size or radius through option objects or defaults", () => {
    assert.deepEqual(literalKeys(), []);
  });

  it("declares literal radius / font-size constants only from the geometry allow-list", () => {
    const declared = literalDeclarations();
    const unlisted = declared.filter(({ id }) => !(allowKeyOf(id) in GEOMETRY_CONSTANTS)).map(({ at, id }) => `${at}  ${id}`);
    assert.deepEqual(unlisted, [], "add a commented GEOMETRY_CONSTANTS entry or use a scale step");
    const stale = Object.keys(GEOMETRY_CONSTANTS).filter((key) => !declared.some((d) => allowKeyOf(d.id) === key));
    assert.deepEqual(stale, [], "remove allow-list entries whose constant no longer exists");
  });

  it("keeps the ready green only in core/scale.js (readyInk)", () => {
    const hits = SOURCES.filter(({ src }) => /#26864e|#3fae6a/i.test(src)).map(({ rel }) => rel);
    assert.deepEqual(hits, []);
  });

  it("colours disabled text only with disabledInk, never dim plus opacity or a hand-rolled dim alpha", () => {
    const stacked = /text_color\(\s*[\w.]*\.dim\s*\)\s*\.opacity\(/;
    // Any alpha on the dim token used as text ink is a hand-rolled disabledInk. Background fills
    // such as `.bg(hexAlpha(t.dim, "22"))` stay allowed, so only text_color arguments count.
    const handRolled = /text_color\(\s*hexAlpha\(\s*[\w.]*\.dim\s*,\s*"[0-9a-f]{2}"\s*\)/i;
    // Opacity stays allowed for drag ghosts and dormant whole-item dimming, not for disabled state.
    const fadedDisabled = /\.when\(\s*!?[\w.]*(?:disabled|reachable|enabled)[\w.]*\s*,\s*\(el\)\s*=>\s*el\.opacity\(/i;
    const hits = SOURCES.filter(
      ({ rel, src }) =>
        [stacked, fadedDisabled].some((re) => re.test(src)) || (handRolled.test(src) && !(rel in DIM_ALPHA_TEXT_ALLOWED)),
    ).map(({ rel }) => rel);
    assert.deepEqual(hits, []);
  });
});
