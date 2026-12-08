// arbor-toast on the shared visual scale: every font size, corner radius,
// padding and gap a Toast card or Peek Window renders is a scale step, and disabled text
// is the one `disabledInk` color. Views render against a recording GPUI stub, so the test
// reads what the surfaces actually ask GPUI to draw.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const records = [];

function makeEl() {
  const calls = [];
  records.push(calls);
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") return undefined;
        if (prop === "__calls") return calls;
        return (...args) => {
          calls.push([prop, args]);
          // Run style callbacks so hover / conditional styles are recorded too.
          if (prop === "hover" && typeof args[0] === "function") args[0](proxy);
          if (prop === "when" && args[0] && typeof args[1] === "function") args[1](proxy);
          return proxy;
        };
      },
    },
  );
  return proxy;
}

let hook;
let views;
let scale;
let accent;

before(async () => {
  globalThis.__arborToastScaleMakeEl = makeEl;
  hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "gpui-kit") return { shortCircuit: true, url: "virtual:toast-scale-gpui-kit" };
      if (specifier === "gpui-base") return { shortCircuit: true, url: "virtual:toast-scale-gpui-base" };
      if (specifier === "herdr") return { shortCircuit: true, url: "virtual:toast-scale-herdr" };
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const mk = "const mk = () => globalThis.__arborToastScaleMakeEl();";
      if (url === "virtual:toast-scale-gpui-kit") {
        return {
          shortCircuit: true,
          format: "module",
          source: `${mk} export class View {} export const div = mk; export const svg = mk; export const image = mk;`,
        };
      }
      if (url === "virtual:toast-scale-gpui-base") {
        return {
          shortCircuit: true,
          format: "module",
          source: `${mk} export const h_flex = mk; export const v_flex = mk; export const Popup = { new: mk };
            export const Input = { new: mk }; export const TextView = { markdown: mk };
            export const InputState = { new: () => ({}) }; export const ScrollHandle = { new: () => ({}) };`,
        };
      }
      if (url === "virtual:toast-scale-herdr") {
        return { shortCircuit: true, format: "module", source: "export {};" };
      }
      return nextLoad(url, context);
    },
  });
  const cards = await import("../mods/arbor-toast/toast-cards.js");
  const header = await import("../mods/arbor-toast/peek-header.js");
  const body = await import("../mods/arbor-toast/peek-body.js");
  scale = await import("../mods/arbor-toast/core/scale.js");
  accent = await import("../mods/arbor-toast/core/accent.js");
  views = { ...cards, ...header, ...body };
});

after(() => hook?.deregister());

const DARK = {
  foreground: "#e6e6e6",
  muted: "#9aa0a8",
  dim: "#6b6f76",
  accent: "#5b8def",
  popover: "#1f2023",
  chrome: "#1b1c1f",
  background: "#151618",
  raised: "#26272b",
  hover: "#2c2d31",
  border: "#33353a",
  input: "#3a3c41",
  blocked: "#e5534b",
  working: "#d4a72c",
  done: "#57ab5a",
};

const SESSION_VM = {
  kind: "session",
  queueId: "q1",
  status: "blocked",
  workspaceName: "kit",
  branch: "main",
  machine: "mac",
  accentKey: "blue",
  program: { key: "claude" },
  sessionTitle: "Fix the build",
  chipLabel: "Blocked",
  detailText: "Approve Bash?",
  canPeek: true,
  peekLabel: "Peek",
};

function renderAll() {
  records.length = 0;
  const t = DARK;
  views.renderToastCard(SESSION_VM, t);
  views.renderToastCard({ ...SESSION_VM, fitHeight: true, status: "idle" }, t, { framed: false });
  views.renderToastCard(
    { kind: "login", queueId: "q2", title: "Sign in", command: "hc machine login", copyLabel: "Copy", copiedLabel: "Copied" },
    t,
  );
  views.renderToastCard({ kind: "generic", queueId: "q3", title: "Hi", singleLineTitle: "Hi", body: "b", singleLineBody: "b" }, t);
  views.renderPeekHeader(
    { ...SESSION_VM, overlayId: "ov1", statusLabel: "Blocked", elapsedLabel: "2m", statusToken: "blocked" },
    t,
  );
  const ui = {
    key: "k",
    hasText: false,
    sending: true,
    error: "boom",
    labels: { approve: "Yes", reject: "No", working: "Working", ended: "Ended", errorBanner: "Err", focusAction: "Focus", sendTooltip: "Send" },
    monoFont: "Menlo",
    placeholder: "Reply",
  };
  views.renderPeekBody({ status: "blocked", blockedKindLabel: "Permission" }, { activity: null }, t, ui);
  views.renderPeekBody(
    { status: "working" },
    { source: "transcript", prompt: "do it", activity: { tool: "Bash", detail: "ls" }, interim: "hm" },
    t,
    { ...ui, sending: false, error: null },
  );
  views.renderPeekBody({ status: "done" }, { screen: "a\nb" }, t, { ...ui, sending: false, error: null });
  return records.flat();
}

function argsOf(calls, methods) {
  return calls.filter(([m]) => methods.includes(m)).map(([m, a]) => [m, a[0]]);
}

describe("arbor-toast renders only shared-scale steps", () => {
  it("uses a TYPE step for every font size", () => {
    const steps = Object.values(scale.TYPE);
    const off = argsOf(renderAll(), ["text_size"]).filter(([, v]) => !steps.includes(v));
    assert.deepEqual(off, [], "font sizes off the type scale");
  });

  it("uses a RADIUS step or a named square-marker radius for every corner radius", () => {
    const steps = [...Object.values(scale.RADIUS), accent.ACCENT_SWATCH_RADIUS, views.LEVEL_SQUARE_RADIUS];
    const off = argsOf(renderAll(), ["rounded"]).filter(([, v]) => !steps.includes(v));
    assert.deepEqual(off, [], "radii off the radius scale");
  });

  it("uses a SPACE step for every padding and gap", () => {
    const steps = Object.values(scale.SPACE);
    const methods = ["p", "px", "py", "pt", "pb", "pl", "pr", "gap"];
    const off = argsOf(renderAll(), methods).filter(([, v]) => !steps.includes(v));
    assert.deepEqual(off, [], "padding/gap off the spacing scale");
  });

  it("keeps the stack gap between toasts on the spacing scale", () => {
    assert.ok(Object.values(scale.SPACE).includes(views.TOAST_STACK_GAP));
  });

  it("keeps reserved control slots fixed (zero jitter)", () => {
    const calls = renderAll();
    const sizes = argsOf(calls, ["size"]).map(([, v]) => v);
    // 20px icon buttons (dismiss, focus, collapse, close) and the 26px send button.
    assert.ok(sizes.filter((v) => v === 20).length >= 5);
    assert.ok(sizes.includes(26));
    const heights = argsOf(calls, ["h"]).map(([, v]) => v);
    for (const h of [18, 20, 22, 34]) assert.ok(heights.includes(h), `row height ${h} must stay`);
  });
});

describe("arbor-toast disabled text uses disabledInk", () => {
  function elementWithChild(label) {
    return records.find((calls) => calls.some(([m, a]) => m === "child" && a[0] === label));
  }

  it("fades disabled quick-reply choices to disabledInk", () => {
    renderAll();
    const yes = elementWithChild("Yes");
    assert.ok(yes, "choice label rendered");
    const colors = argsOf(yes, ["text_color"]).map(([, v]) => v);
    assert.deepEqual(colors, [scale.disabledInk(DARK)]);
  });

  it("fades the disabled send glyph to disabledInk", () => {
    renderAll();
    const send = elementWithChild("…");
    assert.ok(send, "send glyph rendered while sending");
    const colors = argsOf(send, ["text_color"]).map(([, v]) => v);
    assert.deepEqual(colors, [scale.disabledInk(DARK)]);
  });
});

// ADR 0003: a square marker (Workspace Accent swatch, generic level square) must never read as
// a round status dot. GPUI clamps a radius of half the box or more into a circle.
describe("arbor-toast square markers stay square (ADR 0003)", () => {
  function markersWithBg(bg) {
    return records.filter((el) => el.some(([m, a]) => m === "bg" && a[0] === bg));
  }
  function geometry(el) {
    const size = el.find(([m]) => m === "size")?.[1][0];
    const radius = el.find(([m]) => m === "rounded")?.[1][0];
    return { size, radius };
  }

  it("rounds every Workspace Accent swatch with ACCENT_SWATCH_RADIUS, below half its box", () => {
    renderAll();
    const swatches = markersWithBg(accent.resolveAccentHex(SESSION_VM.accentKey, DARK));
    assert.ok(swatches.length >= 2, "toast eyebrow and Peek header both render a swatch");
    for (const el of swatches) {
      const { size, radius } = geometry(el);
      assert.equal(radius, accent.ACCENT_SWATCH_RADIUS);
      assert.ok(radius < size / 2, `swatch ${size}px with radius ${radius} would render round`);
    }
  });

  it("rounds the generic level square with LEVEL_SQUARE_RADIUS, below half its box", () => {
    renderAll();
    const squares = markersWithBg(DARK.accent).filter((el) => geometry(el).size === 8);
    assert.equal(squares.length, 1, "the generic toast renders one level square");
    const { size, radius } = geometry(squares[0]);
    assert.equal(radius, views.LEVEL_SQUARE_RADIUS);
    assert.ok(radius < size / 2, `level square ${size}px with radius ${radius} would render round`);
  });
});
