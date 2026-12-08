// Pure GPUI-free adaptive ink helper for `pane.program_background` surface fusion (Herdr 0.1.20).
// Computes high-contrast foreground/muted/dim/hover/raised tokens from relative luminance while
// preserving legible ADR 0003 attention colors (`working`, `blocked`, `done`).

const HEX6_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidHexColor(hex) {
  return typeof hex === "string" && HEX6_RE.test(hex.trim());
}

function parseRgb(hex) {
  const clean = hex.trim();
  return [
    parseInt(clean.slice(1, 3), 16),
    parseInt(clean.slice(3, 5), 16),
    parseInt(clean.slice(5, 7), 16),
  ];
}

function toHex(rgb) {
  return (
    "#" +
    rgb
      .map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, "0"))
      .join("")
  );
}

function srgbToLinear(channel) {
  const srgb = channel / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex) {
  if (!isValidHexColor(hex)) return 0;
  const [r, g, b] = parseRgb(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const light = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (light + 0.05) / (dark + 0.05);
}

function mixRgb(fromRgb, toRgb, weight) {
  return fromRgb.map((channel, i) => channel + (toRgb[i] - channel) * weight);
}

function ensureContrast(colorHex, bgHex, inkRgb, minContrast = 4.5) {
  const inkHex = toHex(inkRgb);
  if (!isValidHexColor(colorHex)) return inkHex;
  const clean = colorHex.trim();
  if (contrastRatio(clean, bgHex) >= minContrast) return clean;
  const startRgb = parseRgb(clean);
  let lo = 0;
  let hi = 1;
  for (let step = 0; step < 10; step += 1) {
    const mid = (lo + hi) / 2;
    const candidate = toHex(mixRgb(startRgb, inkRgb, mid));
    if (contrastRatio(candidate, bgHex) >= minContrast) hi = mid;
    else lo = mid;
  }
  const adjusted = toHex(mixRgb(startRgb, inkRgb, hi));
  return contrastRatio(adjusted, bgHex) >= minContrast ? adjusted : inkHex;
}

export function programInk(baseTheme, background) {
  if (!isValidHexColor(background)) return null;
  const bg = background.trim();
  const bgRgb = parseRgb(bg);
  const light = relativeLuminance(bg);
  const blackContrast = (light + 0.05) / 0.05;
  const whiteContrast = 1.05 / (light + 0.05);
  const inkChannel = blackContrast >= whiteContrast ? 0 : 255;
  const inkRgb = [inkChannel, inkChannel, inkChannel];
  const mix = (weight) => toHex(mixRgb(bgRgb, inkRgb, weight));

  const foreground = mix(1);
  const muted = ensureContrast(mix(0.88), bg, inkRgb, 4.5);
  const dim = ensureContrast(mix(0.76), bg, inkRgb, 4.5);
  const hover = mix(0.14);
  const raised = mix(0.08);
  const border = mix(0.24);

  return {
    ...(baseTheme ?? {}),
    background: bg,
    raised,
    hover,
    border,
    foreground,
    muted,
    dim,
    accent: ensureContrast(baseTheme?.accent, bg, inkRgb, 4.5),
    working: ensureContrast(baseTheme?.working, bg, inkRgb, 4.5),
    blocked: ensureContrast(baseTheme?.blocked, bg, inkRgb, 4.5),
    done: ensureContrast(baseTheme?.done, bg, inkRgb, 4.5),
    ansi3: ensureContrast(baseTheme?.ansi3 ?? baseTheme?.working, bg, inkRgb, 4.5),
  };
}
