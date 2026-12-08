import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createFollowBottom,
  followBottomOnContent,
  followBottomOnMetrics,
  followBottomOnScroll,
  followBottomSettled,
  peekContentKey,
} from "../mods/arbor-toast/core/peek-follow.js";

describe("Peek follow-bottom rule", () => {
  it("a fresh body starts pinned and scrolls to the end on its first content", () => {
    const state = createFollowBottom();
    assert.equal(state.pinned, true);
    const step = followBottomOnContent(state, "v1");
    assert.equal(step.scrollToEnd, true);
    assert.equal(step.state.pinned, true);
  });

  it("stays pinned and scrolls to the end each time the content changes at the bottom", () => {
    let { state } = followBottomOnContent(createFollowBottom(), "v1");
    const same = followBottomOnContent(state, "v1");
    assert.equal(same.scrollToEnd, false, "a re-render with the same content does not scroll");
    const grown = followBottomOnContent(same.state, "v2");
    assert.equal(grown.scrollToEnd, true);
    assert.equal(grown.state.pinned, true);
  });

  it("a scroll up unpins: new output holds the position", () => {
    let { state } = followBottomOnContent(createFollowBottom(), "v1");
    // 400px of content in a 100px viewport, wheeled up 120 window px from the end.
    state = followBottomOnScroll(state, {
      offset: { x: 0, y: 300 },
      contentSize: { width: 300, height: 400 },
      viewportSize: { width: 300, height: 100 },
      deltaY: 120,
      zoom: 1,
    });
    assert.equal(state.pinned, false);
    const next = followBottomOnContent(state, "v2");
    assert.equal(next.scrollToEnd, false);
    assert.equal(next.state.pinned, false);
  });

  it("scrolling back to the end re-pins and follows again", () => {
    let state = { pinned: false, contentKey: "v1" };
    state = followBottomOnScroll(state, {
      offset: { x: 0, y: 260 },
      contentSize: { width: 300, height: 400 },
      viewportSize: { width: 300, height: 100 },
      deltaY: -80,
      zoom: 1,
    });
    assert.equal(state.pinned, true);
    assert.equal(followBottomOnContent(state, "v2").scrollToEnd, true);
  });

  it("reads the wheel delta in window px, divided by settings().zoom", () => {
    const metrics = {
      offset: { x: 0, y: 280 },
      contentSize: { width: 300, height: 400 },
      viewportSize: { width: 300, height: 100 },
    };
    // 40 window px down at zoom 2 is 20 logical px: 280 + 20 reaches the end (300).
    assert.equal(followBottomOnScroll({ pinned: false, contentKey: "v1" }, { ...metrics, deltaY: -40, zoom: 2 }).pinned, true);
    // 30 window px down at zoom 2 is 15 logical px: 295 stays short of the end.
    assert.equal(followBottomOnScroll({ pinned: false, contentKey: "v1" }, { ...metrics, deltaY: -30, zoom: 2 }).pinned, false);
  });

  it("content that fits the viewport is always at the bottom, so a wheel there keeps it pinned", () => {
    const state = followBottomOnScroll(createFollowBottom(), {
      offset: { x: 0, y: 0 },
      contentSize: { width: 300, height: 100 },
      viewportSize: { width: 300, height: 100 },
      deltaY: 50,
      zoom: 1,
    });
    assert.equal(state.pinned, true);
  });

  it("before the first layout (all zero) a wheel does not unpin", () => {
    const zero = { width: 0, height: 0 };
    const state = followBottomOnScroll(createFollowBottom(), {
      offset: { x: 0, y: 0 },
      contentSize: zero,
      viewportSize: zero,
      deltaY: 50,
      zoom: 1,
    });
    assert.equal(state.pinned, true);
  });

  it("the body's scroll column tracks a scroll handle and applies the rule (source check)", () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const toastModDir = path.resolve(__dirname, "..", "mods", "arbor-toast");
    const strip = (src) => src.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
    const bodySrc = strip(fs.readFileSync(path.join(toastModDir, "peek-body.js"), "utf8"));
    const sessionSrc = strip(fs.readFileSync(path.join(toastModDir, "peek-body-session.js"), "utf8"));

    const root = bodySrc.slice(bodySrc.indexOf("export function renderPeekBody"));
    const column = root.slice(root.indexOf("peek-body-scroll-"), root.indexOf("renderBlockedChoices("));
    assert.match(column, /\.track_scroll\(ui\.scrollHandle\)/, "the scroll column tracks the body's handle");
    assert.match(column, /\.on_scroll_wheel\(/, "wheel scrolls feed the rule");
    assert.match(column, /peek-body-end-/, "an end marker is the column's last child");

    assert.match(sessionSrc, /ScrollHandle\.new\(\)/, "the session owns the handle");
    assert.match(sessionSrc, /scrollHandle\?\.release\?\.\(\)/, "close releases the handle");
    assert.match(sessionSrc, /createFollowBottom\(\)/, "a fresh body starts pinned");
    assert.match(sessionSrc, /followBottomOnContent\(/);
    assert.match(sessionSrc, /followBottomOnScroll\(/);
    assert.match(sessionSrc, /scroll_to_item\(1\)/, "pinned content changes scroll to the end marker");
    assert.match(sessionSrc, /readZoom\(herdr\.settings\?\.\(\)\)/, "the wheel delta is read against settings().zoom");
    assert.match(sessionSrc, /followBottomOnMetrics\(/, "a scrollbar drag is read from the handle between renders");
  });
});

describe("Peek content key: what counts as new content for the follow-bottom rule", () => {
  const feed = { version: 4, menu: [{ key: "1" }, { key: "2" }] };
  const base = peekContentKey({ status: "blocked", feed, loading: false, error: null });

  it("is stable while nothing the body shows has changed", () => {
    assert.equal(peekContentKey({ status: "blocked", feed: { ...feed }, loading: false, error: null }), base);
  });

  it("changes with the status, a new feed version, the menu size, loading, or an error banner", () => {
    const variants = [
      { status: "working", feed, loading: false, error: null },
      { status: "blocked", feed: { ...feed, version: 5 }, loading: false, error: null },
      { status: "blocked", feed: { ...feed, menu: [{ key: "1" }] }, loading: false, error: null },
      { status: "blocked", feed, loading: true, error: null },
      { status: "blocked", feed, loading: false, error: "unreachable" },
    ];
    const keys = new Set(variants.map(peekContentKey));
    assert.equal(keys.size, variants.length);
    assert.equal(keys.has(base), false);
  });

  it("tolerates a missing feed", () => {
    assert.equal(typeof peekContentKey({ status: "idle", feed: null }), "string");
  });
});

describe("Peek follow-bottom: a scrollbar drag (no wheel event) is read from the handle", () => {
  const metricsAt = (y) => ({
    offset: { x: 0, y },
    contentSize: { width: 300, height: 400 },
    viewportSize: { width: 300, height: 100 },
  });

  it("once the last scroll to the end has settled, a handle above the end unpins", () => {
    let { state } = followBottomOnContent(createFollowBottom(), "v1");
    state = followBottomSettled(state);
    state = followBottomOnMetrics(state, metricsAt(120));
    assert.equal(state.pinned, false);
    assert.equal(followBottomOnContent(state, "v2").scrollToEnd, false, "new output holds the position");
  });

  it("before that scroll has settled, the handle may still lag: it does not unpin", () => {
    const { state } = followBottomOnContent(createFollowBottom(), "v1");
    assert.equal(followBottomOnMetrics(state, metricsAt(120)).pinned, true);
    // New content since it settled: the handle measures the old layout, so wait for the next settle.
    const settled = followBottomSettled(state);
    const grown = followBottomOnContent(settled, "v2").state;
    assert.equal(followBottomOnMetrics(grown, metricsAt(120)).pinned, true);
  });

  it("dragging back to the end re-pins", () => {
    const state = { pinned: false, contentKey: "v1", settledKey: null };
    assert.equal(followBottomOnMetrics(state, metricsAt(300)).pinned, true);
    assert.equal(followBottomOnMetrics(state, metricsAt(200)).pinned, false);
  });
});
