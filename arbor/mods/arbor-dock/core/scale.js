// Pure GPUI-free shared visual scale, mirrored byte-for-byte in every Arbor mod
// (`arbor-sidebar`, `arbor-dock`, `arbor-status`, `arbor-toast`, `arbor-pane`; guarded by
// tests/arbor-scale.test.js) so sizes, radii, spacing, disabled text and the ready green
// read the same in every surface without cross-mod imports.

import { hexAlpha } from "./color.js";

// Type steps (px). Nothing renders below `xs`; nudged sizes snap to the nearest step.
export const TYPE = Object.freeze({ xs: 10.5, sm: 11.5, md: 12.5, lg: 14 });

// Corner radius steps (px) plus a full pill for round badges and toggles.
export const RADIUS = Object.freeze({ sm: 4, md: 6, lg: 8, pill: 999 });

// Padding and gap steps on a 2px grid; the key counts 2px units (`s3` = 6px).
// Layout-contract geometry (row height, dock heights, ADR 0013 slot sizes) stays in
// named constants, not here.
export const SPACE = Object.freeze({ s1: 2, s2: 4, s3: 6, s4: 8, s6: 12, s8: 16 });

const READY_INK = Object.freeze({ light: "#26864e", dark: "#3fae6a" });

function isLightSurface(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-f]{6}/i.test(hex)) return false;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 150;
}

// Ready/connected status green (ADR 0003: a status color, never an attention token).
// `surface` (a hex), when given, is what the green sits on and decides light versus dark;
// otherwise the theme's chrome, background or popover does.
export function readyInk(theme, surface = null) {
  const ground = surface || theme?.chrome || theme?.background || theme?.popover;
  return isLightSurface(ground) ? READY_INK.light : READY_INK.dark;
}

// The single disabled-text color: the dim token at ~53% of its own alpha. Disabled text
// never stacks `opacity()` on top; opacity stays for drag ghosts and dormant whole items.
export function disabledInk(theme) {
  return hexAlpha(theme?.dim, "88");
}
