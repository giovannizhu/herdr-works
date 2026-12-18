// A theme color washed over another, as one opaque color: GPUI takes a color per fill, and theme()
// tokens are `#rrggbb`, so a soft tint is mixed here rather than stacked with opacity.

function parse(hex) {
  const raw = typeof hex === "string" ? hex.trim().replace(/^#/, "") : "";
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(raw)) return null;
  return [0, 2, 4].map((i) => Number.parseInt(raw.slice(i, i + 2), 16));
}

/** `color` laid over `base` at `amount` (0..1), as `#rrggbb`; `color` itself when either is not a hex color. */
export function tint(color, base, amount) {
  const top = parse(color);
  const under = parse(base);
  if (!top || !under) return color;
  const a = Math.max(0, Math.min(1, Number(amount) || 0));
  return `#${top.map((c, i) => Math.round(c * a + under[i] * (1 - a)).toString(16).padStart(2, "0")).join("")}`;
}
