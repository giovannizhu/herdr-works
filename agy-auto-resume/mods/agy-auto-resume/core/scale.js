// Pure GPUI-free visual scale and color helpers for Agy Auto Resume,
// matching Arbor's typographic, corner-radius, spacing, and ready-ink tokens
// without cross-mod imports.

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

// Type steps (px).
export const TYPE = Object.freeze({ xs: 10.5, sm: 11.5, md: 12.5, lg: 14 });

// Corner radius steps (px) plus pill radius for badges and toggles.
export const RADIUS = Object.freeze({ sm: 4, md: 6, lg: 8, pill: 999 });

// Padding and gap steps on a 2px grid (`s3` = 6px).
export const SPACE = Object.freeze({ s1: 2, s2: 4, s3: 6, s4: 8, s6: 12, s8: 16 });

const READY_INK = Object.freeze({ light: "#26864e", dark: "#3fae6a" });
const WARN_INK = Object.freeze({ light: "#b45309", dark: "#e09f3e" });

export function hexAlpha(hex, alpha) {
  if (typeof hex !== "string" || !HEX.test(hex)) return hex;
  let body = hex.slice(1);
  if (body.length <= 4) body = [...body].map((c) => c + c).join("");
  const own = body.length === 8 ? parseInt(body.slice(6), 16) : 255;
  const scaled = Math.round((own * parseInt(alpha, 16)) / 255);
  return `#${body.slice(0, 6)}${scaled.toString(16).padStart(2, "0")}`;
}

function isLightSurface(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}/i.test(hex)) return false;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 150;
}

// Ready / connected status green (never reuses agent attention colors).
export function readyInk(theme, surface = null) {
  const ground = surface || theme?.chrome || theme?.background || theme?.popover;
  return isLightSurface(ground) ? READY_INK.light : READY_INK.dark;
}

// High-contrast (>= 4.5:1) amber ink for Setup needed / Update needed badges
// on both light and dark surfaces (never reuses agent attention colors).
export function warnInk(theme, surface = null) {
  const ground = surface || theme?.chrome || theme?.background || theme?.popover;
  return isLightSurface(ground) ? WARN_INK.light : WARN_INK.dark;
}
