import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PEEK_BODY_ROLE,
  PEEK_HEADER_HEIGHT,
  PEEK_HEADER_ROLE,
  PEEK_RESIZE_MIN_INTERVAL_MS,
  PEEK_WINDOW_DEFAULT_HEIGHT,
  PEEK_WINDOW_MAX_MENU_CHOICES,
  PEEK_WINDOW_MARGIN_BOTTOM,
  PEEK_WINDOW_MIN_MARGIN,
  applyAdaptivePeekHeight,
  buildPeekOverlaySpec,
  computeAdaptivePeekHeight,
  peekFrameFromBounds,
  resolvePeekResize,
  resolvePeekResizeSpec,
  claimPeekRegistration,
  releasePeekRegistration,
  peekRegistryOverlay,
  updatePeekRegistry,
  PEEK_REGISTRY_OVERLAYS_KEY,
} from "../mods/arbor-toast/core/peek-window.js";
import { readLogicalViewport, readViewportSize, readZoom } from "../mods/arbor-toast/core/viewport.js";

// The open-Peek registry (`herdr-works.arbor.openPips`) plus who owns each entry. A Peek Window
// reopened under its key (to resize) hands its entry to the new window, so the old header's
// close() can't drop a terminal the new window still shows.
describe("Peek registry ownership across a same-key reopen", () => {
  it("the old window's close keeps the entry once a newer window has claimed it, whichever runs first", () => {
    // Old window open.
    let reg = claimPeekRegistration({ openPips: [], owners: {} }, "t7", "old");
    assert.deepEqual(reg.openPips, ["t7"]);

    // Resize: the new window claims before the old one closes...
    let a = claimPeekRegistration(reg, "t7", "new");
    a = releasePeekRegistration(a, "t7", "old");
    assert.deepEqual(a.openPips, ["t7"], "old close after new claim keeps the terminal");

    // ...and the body hands the entry over before the reopen, so old-close-first also keeps it.
    let b = claimPeekRegistration(reg, "t7", "new");
    b = releasePeekRegistration(b, "t7", "old");
    b = claimPeekRegistration(b, "t7", "new");
    assert.deepEqual(b.openPips, ["t7"]);
  });

  it("the owning window's close drops the entry; other terminals keep their place", () => {
    let reg = claimPeekRegistration({ openPips: [], owners: {} }, "t3", "a");
    reg = claimPeekRegistration(reg, "t7", "b");
    reg = releasePeekRegistration(reg, "t7", "b");
    assert.deepEqual(reg.openPips, ["t3"]);
    assert.equal(reg.owners.t7, undefined);
    // A close without a token (a window that never claimed) still unregisters.
    reg = releasePeekRegistration(reg, "t3", null);
    assert.deepEqual(reg.openPips, []);
  });

  it("an entry registered without an owner (another opener) is released by any close", () => {
    const reg = releasePeekRegistration({ openPips: ["t7"], owners: {} }, "t7", "x");
    assert.deepEqual(reg.openPips, []);
  });

  it("the overlay spec hands the claim token to the new header", () => {
    const spec = buildPeekOverlaySpec({ terminal: "t7", status: "blocked" }, null, { pipToken: "new" });
    const header = spec.layout.children.find((c) => c.content.props.role === PEEK_HEADER_ROLE);
    assert.equal(header.content.props.pipToken, "new");
    const plain = buildPeekOverlaySpec({ terminal: "t7" }, null, {});
    assert.equal(plain.layout.children[0].content.props.pipToken, undefined);
  });
});

describe("Peek resize follows the menu both ways and keeps the window where it is", () => {
  const viewport = { width: 1440, height: 900 };
  const blockedProps = {
    role: PEEK_BODY_ROLE,
    terminal: "t7",
    status: "blocked",
    oscMsg: "Allow bash: rm -rf dist",
  };

  it("goes back to the non-blocked height once the menu is answered", () => {
    const sized = { ...blockedProps, menuCount: 3 };
    const spec = resolvePeekResizeSpec(sized, { status: "working", menuCount: 0, viewport, openPips: ["t7"] });
    assert.ok(spec, "an answered menu resizes the window");
    assert.equal(spec.height, PEEK_WINDOW_DEFAULT_HEIGHT);
    // The reopened body is sized for no menu, so it doesn't resize again.
    const body = spec.layout.children[1].content.props;
    assert.equal(body.menuCount, undefined);
    assert.equal(body.status, "working");
    assert.equal(
      resolvePeekResizeSpec(body, { status: "working", menuCount: 0, viewport, openPips: ["t7"] }),
      null,
    );
  });

  it("holds the window while blocked with the menu not read yet, and once it has ended", () => {
    const sized = { ...blockedProps, menuCount: 3 };
    assert.equal(resolvePeekResizeSpec(sized, { status: "blocked", menuCount: 0, viewport }), null);
    assert.equal(resolvePeekResizeSpec(sized, { status: "ended", menuCount: 0, viewport }), null);
  });

  it("carries where the window opened in the body's props", () => {
    const spec = buildPeekOverlaySpec(blockedProps, viewport, { zoom: 2, cascadeIndex: 0 });
    const body = spec.layout.children[1].content.props;
    assert.deepEqual(body.frame, { x: spec.at.x / 2, y: spec.at.y / 2, height: spec.height });
  });

  // Herdr keeps a window in place on a same-key reopen and ignores `at` (seen live).
  it("grows in place from the top edge when the taller window still fits", () => {
    const props = { ...blockedProps, frame: { x: 200, y: 100, height: 230 } };
    const out = resolvePeekResize(props, { status: "blocked", menuCount: 4, viewport, zoom: 2, openPips: ["t7"] });
    assert.equal(out.move, false);
    assert.ok(out.spec.height > 230);
    assert.deepEqual(out.spec.at, { x: 400, y: 200 });
    assert.deepEqual(out.spec.layout.children[1].content.props.frame, { x: 200, y: 100, height: out.spec.height });
  });

  it("moves up keeping the bottom edge when growing in place would leave the screen", () => {
    // Bottom-anchored cascade slot: 230 tall, bottom edge at 860 of a 900 viewport.
    const props = { ...blockedProps, frame: { x: 900, y: 630, height: 230 } };
    const out = resolvePeekResize(props, { status: "working", menuCount: 0, viewport, openPips: ["t7"] });
    assert.equal(out.move, true);
    assert.equal(out.spec.height, PEEK_WINDOW_DEFAULT_HEIGHT);
    assert.deepEqual(out.spec.at, { x: 900, y: 860 - PEEK_WINDOW_DEFAULT_HEIGHT });
  });

  it("prefers where a pointer move saw the window over where it opened", () => {
    const props = { ...blockedProps, frame: { x: 900, y: 630, height: 230 } };
    const out = resolvePeekResize(props, {
      status: "working",
      menuCount: 0,
      viewport,
      openPips: ["t7"],
      frame: { x: 300, y: 100 },
    });
    assert.equal(out.move, false);
    assert.deepEqual(out.spec.at, { x: 300, y: 100 });
  });

  it("clamps a moved window inside the top margin", () => {
    const props = { ...blockedProps, frame: { x: 200, y: 700, height: 100 } };
    const out = resolvePeekResize(props, { status: "blocked", menuCount: 6, viewport, openPips: ["t7"] });
    assert.ok(out.spec.at.y >= PEEK_WINDOW_MIN_MARGIN);
    assert.ok(out.spec.at.y + out.spec.height <= viewport.height - PEEK_WINDOW_MIN_MARGIN);
  });

  it("compares against the window's real height when it is known", () => {
    const height = computeAdaptivePeekHeight(blockedProps, { menuCount: 3 });
    // Props say no menu was sized for, but the window already has the 3-choice height.
    assert.equal(
      resolvePeekResizeSpec(
        { ...blockedProps, frame: { x: 10, y: 10, height } },
        { status: "blocked", menuCount: 3, viewport },
      ),
      null,
    );
  });

  it("waits out a minimum interval after the last resize, so a flapping status can't loop", () => {
    const sized = { ...blockedProps, menuCount: 3, resizedAt: 10_000 };
    const opts = { status: "working", menuCount: 0, viewport, openPips: ["t7"] };
    assert.equal(resolvePeekResizeSpec(sized, { ...opts, now: 10_000 + PEEK_RESIZE_MIN_INTERVAL_MS - 1 }), null);
    const spec = resolvePeekResizeSpec(sized, { ...opts, now: 10_000 + PEEK_RESIZE_MIN_INTERVAL_MS });
    assert.ok(spec);
    assert.equal(spec.layout.children[1].content.props.resizedAt, 10_000 + PEEK_RESIZE_MIN_INTERVAL_MS);
  });

  it("sizes at most the named choice cap", () => {
    assert.equal(PEEK_WINDOW_MAX_MENU_CHOICES, 6);
    const spec = resolvePeekResizeSpec(blockedProps, { status: "blocked", menuCount: 9, viewport, pipToken: "n" });
    assert.equal(spec.layout.children[1].content.props.menuCount, PEEK_WINDOW_MAX_MENU_CHOICES);
    assert.equal(spec.layout.children[0].content.props.pipToken, "n");
  });

  it("reads the window's top-left from its header's or body's on-screen bounds", () => {
    // Header block at window (100+1+12, 50+1+10), zoom 2 doubles everything in window px.
    assert.deepEqual(peekFrameFromBounds({ x: 226, y: 122, width: 900, height: 100 }, PEEK_HEADER_ROLE, 2), {
      x: 100,
      y: 50,
    });
    assert.deepEqual(
      peekFrameFromBounds({ x: 113, y: 50 + 1 + 10 + PEEK_HEADER_HEIGHT + 8, width: 450, height: 200 }, PEEK_BODY_ROLE, 1),
      { x: 100, y: 50 },
    );
    assert.equal(peekFrameFromBounds(null, PEEK_BODY_ROLE, 1), null);
  });
});

describe("shared viewport reader (core/viewport.js)", () => {
  it("reads the ambient window's size in window px and survives a throw or empty size", () => {
    assert.deepEqual(readViewportSize({ window: { viewport_size: () => ({ width: 1508, height: 820 }) } }), {
      width: 1508,
      height: 820,
    });
    assert.equal(readViewportSize({ window: { viewport_size: () => { throw new Error("outside a host call"); } } }), null);
    assert.equal(readViewportSize({}), null);
  });

  it("reads settings().zoom, defaulting to 1, and divides the window size by it", () => {
    assert.equal(readZoom({ zoom: 2 }), 2);
    assert.equal(readZoom({ zoom: 0 }), 1);
    assert.equal(readZoom(null), 1);
    const root = { window: { viewport_size: () => ({ width: 2880, height: 1800 }) } };
    assert.deepEqual(readLogicalViewport(root, 2), { width: 1440, height: 900 });
    assert.equal(readLogicalViewport({}, 2), null);
  });
});

describe("Peek body render wiring", async () => {
  const { readFileSync } = await import("node:fs");
  const read = (f) => readFileSync(new URL(`../mods/arbor-toast/${f}`, import.meta.url), "utf8");
  const body = read("peek-body.js");
  const header = read("peek-header.js");

  it("the choices block scrolls on its own only past the choice cap", () => {
    const block = body.slice(body.indexOf("function renderBlockedChoices"), body.indexOf("function renderActivityLine"));
    assert.match(block, /const cap = PEEK_WINDOW_MAX_MENU_CHOICES;/);
    assert.match(block, /\.flex_none\(\)/, "the block never shrinks below its choices");
    // A content-sized scroll container here steals the prompt column's space (seen live), so the
    // scroll comes only with a definite height, past the cap.
    assert.match(block, /\.when\(choices\.length > cap, \(el\) =>\s*el\.h\(.*\)\.overflow_y_scrollbar\(\)/);
    assert.equal(block.match(/overflow_y_scrollbar/g).length, 1);
  });

  it("reads hasMenu through one helper", () => {
    assert.equal(body.match(/Array\.isArray\(feed\??\.menu\)/g).length, 1);
  });

  it("both Peek blocks report pointer moves so a resize keeps the window's place", () => {
    assert.match(body, /\.on_mouse_move\(\(e, _cx\) => handlers\.onPointer\?\.\(e\)\)/);
    assert.match(header, /\.on_mouse_move\(\(e, _cx\) => onPointer\?\.\(e\)\)/);
  });
});

describe("adaptive height keeps the body's window record in step", () => {
  it("re-anchors the body's frame with the adapted height", () => {
    const viewport = { width: 1440, height: 900 };
    const meta = { terminal: "t7", status: "blocked", oscMsg: "Allow bash: ls" };
    const raw = buildPeekOverlaySpec({ terminal: "t7" }, viewport, { zoom: 2, cascadeIndex: 0 });
    const spec = applyAdaptivePeekHeight(raw, meta, viewport, { zoom: 2, cascadeIndex: 0 });
    assert.notEqual(spec.height, raw.height);
    const body = spec.layout.children[1].content.props;
    assert.deepEqual(body.frame, { x: spec.at.x / 2, y: spec.at.y / 2, height: spec.height });
  });
});

describe("the open-Peek registry knows each window's live overlay id (close-peek:<terminal>)", () => {
  it("records the overlay a claim names, and a later claim's overlay replaces it", () => {
    let reg = claimPeekRegistration({}, "t7", "a", "o1");
    assert.deepEqual(reg.overlays, { t7: "o1" });
    // The body reopened the window to resize: the new header claims with the new id.
    reg = claimPeekRegistration(reg, "t7", "b", "o2");
    assert.deepEqual(reg.overlays, { t7: "o2" });
    assert.equal(peekRegistryOverlay(reg, "t7"), "o2");
  });

  it("keeps a recorded overlay when a claim names none", () => {
    const reg = claimPeekRegistration(claimPeekRegistration({}, "t7", "a", "o1"), "t7", "b");
    assert.equal(peekRegistryOverlay(reg, "t7"), "o1");
  });

  it("drops the overlay with its owner, and keeps it when a newer window owns the entry", () => {
    const reg = claimPeekRegistration({}, "t7", "b", "o2");
    assert.equal(peekRegistryOverlay(releasePeekRegistration(reg, "t7", "a"), "t7"), "o2");
    const released = releasePeekRegistration(reg, "t7", "b");
    assert.equal(peekRegistryOverlay(released, "t7"), null);
    assert.deepEqual(released.openPips, []);
  });

  it("reads and writes the overlays through Herdr's shared store", () => {
    const store = {};
    const host = { shared: (k) => store[k], setShared: (k, v) => (store[k] = v) };
    updatePeekRegistry(host, (reg) => claimPeekRegistration(reg, "t7", "a", "o9"));
    assert.deepEqual(store[PEEK_REGISTRY_OVERLAYS_KEY], { t7: "o9" });
    assert.equal(peekRegistryOverlay(updatePeekRegistry(host, (reg) => reg), "t7"), "o9");
  });
});

describe("close-peek closes the window its header recorded", async () => {
  const { readFileSync } = await import("node:fs");
  const main = readFileSync(new URL("../mods/arbor-toast/main.js", import.meta.url), "utf8");

  it("the header claims with its props().overlay, and re-claims when a reopen hands it a new one", () => {
    assert.match(main, /this\.claimPeekRegistration\(p\.pipToken, p\.overlay\)/);
    assert.match(main, /p\.overlay !== this\.peekOverlay/);
  });

  it("close-peek closes by the recorded id before releasing the entry", () => {
    assert.match(main, /peekRegistryOverlay\(/);
    assert.match(main, /this\.closePeekWindow\(explicitTerminal\)/);
  });
});
