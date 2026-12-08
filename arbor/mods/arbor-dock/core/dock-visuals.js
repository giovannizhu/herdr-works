// GPUI-free Focus Dock Variant A (Bottom-Rail Hierarchy — untinted chrome surface, inset bottom rail
// on inactive tabs, seamless t.background + full-width bottom bar on focused tabs) visual tokens,
// contrast helpers, reserved 22px trailing slot resolver, and bare multi-pane status pip helpers.
// Kept inside `arbor-dock/core/` so cross-mod mirrored `accent.js` and `color.js` stay untouched.

import { isAttentionStatus, statusToken } from "./agent-status.js";
import { isLightTheme, resolveAccentHex } from "./accent.js";
import { hexAlpha } from "./color.js";
import { RADIUS, SPACE, TYPE } from "./scale.js";

export const MAX_VISIBLE_PANE_PIPS = 6;

export const VARIANT_A_RAIL_ALPHA = Object.freeze({
  darkRest: "9e", // ~62%
  lightRest: "a6", // ~65%
  darkHover: "d4", // ~83%
  lightHover: "db", // ~86%
  darkDormantRest: "4a", // ~29%
  lightDormantRest: "52", // ~32%
  darkDormantHover: "85", // ~52%
  lightDormantHover: "8f", // ~56%
});

/**
 * Whether a pill's title needs its Workspace name for context: a Branch Group always, a Session
 * when Session Projection flagged its title as a generic shell (`genericTitle`).
 */
export function isAmbiguousPillTitle(pill) {
  if (!pill || typeof pill !== "object") return false;
  if (pill.kind === "branch-group") return true;
  if (pill.kind === "session") return pill.genericTitle === true;
  return false;
}

export function resolvePillDisplayTitle(pill) {
  const title = String(pill?.label ?? "");
  if (!isAmbiguousPillTitle(pill)) {
    return { prefix: null, title, ambiguous: false };
  }
  const workspaceName = typeof pill.workspaceName === "string" ? pill.workspaceName.trim() : "";
  const trimmedTitle = title.trim();
  if (!workspaceName) {
    return { prefix: null, title, ambiguous: true };
  }
  const lowerWs = workspaceName.toLowerCase();
  const lowerTitle = trimmedTitle.toLowerCase();
  if (
    lowerWs === lowerTitle ||
    lowerTitle.startsWith(`${lowerWs} ·`) ||
    lowerTitle.startsWith(`${lowerWs}:`) ||
    lowerTitle.startsWith(`${lowerWs} /`) ||
    lowerTitle.startsWith(`${lowerWs} —`) ||
    lowerTitle.startsWith(`${lowerWs} - `)
  ) {
    return { prefix: null, title, ambiguous: true };
  }
  return { prefix: workspaceName, title, ambiguous: true };
}

export function resolveTabTrailingActionIcon(pill) {
  const isPinnedUnpin =
    (pill?.zone === "pinned" || pill?.kind === "workspace" || pill?.kind === "branch-group") &&
    pill?.closeAction !== "close-tab";
  if (isPinnedUnpin) {
    return {
      action: "unpin",
      icon: "mods/workspace-chrome/pin-off.svg",
      size: 11.5,
    };
  }
  return {
    action: "close-tab",
    icon: "mods/pane/close.svg",
    size: 10.5,
  };
}

export const PILL_CAPSULE_SPECS = Object.freeze({
  pinned: Object.freeze({
    idPrefix: "arbor-pin",
    radius: 0,
    padLeft: SPACE.s6,
    padRight: SPACE.s3,
    gap: SPACE.s3,
    textSize: TYPE.md,
    labelMaxW: 196,
    trailingSlotPx: 22,
    activeBarHeight: 2,
    multiRowActiveBarHeight: 2.5,
    allowDormant: true,
    trackLayout: true,
  }),
  recent: Object.freeze({
    idPrefix: "arbor-recent",
    radius: 0,
    padLeft: SPACE.s6,
    padRight: SPACE.s3,
    gap: SPACE.s3,
    textSize: TYPE.md,
    labelMaxW: 196,
    trailingSlotPx: 22,
    activeBarHeight: 2,
    multiRowActiveBarHeight: 2.5,
    allowDormant: false,
    trackLayout: false,
  }),
});

export function resolvePanePipColor(status, theme = {}) {
  // Attention states take their Agent Status token; idle pips stay dim.
  if (isAttentionStatus(status)) return theme[statusToken(status)];
  return theme.dim ?? (isLightTheme(theme) ? "#8a94a6" : "#6b7488");
}

export function buildSplitPanePips(splitPanes = [], paneCount = 1, theme = {}) {
  const list = Array.isArray(splitPanes) ? splitPanes : [];
  const totalCount = Math.max(list.length, Number(paneCount) || 1);
  if (totalCount <= 1) return null;

  const visibleCount = Math.min(MAX_VISIBLE_PANE_PIPS, totalCount);
  const pips = [];
  for (let i = 0; i < visibleCount; i += 1) {
    const pane = list[i] ?? null;
    const status = isAttentionStatus(pane?.status) ? pane.status : "idle";
    pips.push({
      paneId: pane?.paneId ?? null,
      status,
      color: resolvePanePipColor(status, theme),
      focused: Boolean(pane?.focused),
    });
  }

  return {
    pips,
    overflowCount: Math.max(0, totalCount - MAX_VISIBLE_PANE_PIPS),
    totalCount,
  };
}

export function parseHexColor(hex) {
  if (typeof hex !== "string") return null;
  const trimmed = hex.trim();
  if (!trimmed.startsWith("#")) return null;
  const raw = trimmed.slice(1);
  if (raw.length === 3 || raw.length === 4) {
    const r = Number.parseInt(raw[0] + raw[0], 16);
    const g = Number.parseInt(raw[1] + raw[1], 16);
    const b = Number.parseInt(raw[2] + raw[2], 16);
    const a = raw.length === 4 ? Number.parseInt(raw[3] + raw[3], 16) / 255 : 1;
    if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
    return null;
  }
  if (raw.length === 6 || raw.length === 8) {
    const r = Number.parseInt(raw.slice(0, 2), 16);
    const g = Number.parseInt(raw.slice(2, 4), 16);
    const b = Number.parseInt(raw.slice(4, 6), 16);
    const a = raw.length === 8 ? Number.parseInt(raw.slice(6, 8), 16) / 255 : 1;
    if ([r, g, b, a].every(Number.isFinite)) return { r, g, b, a };
  }
  return null;
}

function rgbToHex(r, g, b) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

export function mixHexColors(colorA, colorB, weightA = 0.5) {
  const a = parseHexColor(colorA);
  const b = parseHexColor(colorB);
  if (!a) return colorB ?? colorA;
  if (!b) return colorA;
  const w = Math.max(0, Math.min(1, Number(weightA) || 0));
  return rgbToHex(a.r * w + b.r * (1 - w), a.g * w + b.g * (1 - w), a.b * w + b.b * (1 - w));
}

export const mixHex = mixHexColors;

export function compositeOver(fgHex, bgHex) {
  const fg = parseHexColor(fgHex);
  const bg = parseHexColor(bgHex);
  if (!fg) return bgHex ?? fgHex;
  if (!bg || fg.a >= 1) return rgbToHex(fg.r, fg.g, fg.b);
  const a = Math.max(0, Math.min(1, fg.a));
  return rgbToHex(
    fg.r * a + bg.r * (1 - a),
    fg.g * a + bg.g * (1 - a),
    fg.b * a + bg.b * (1 - a),
  );
}

function linearChannel(c) {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb) {
  if (!rgb) return 0;
  return 0.2126 * linearChannel(rgb.r) + 0.7152 * linearChannel(rgb.g) + 0.0722 * linearChannel(rgb.b);
}

export function contrastRatio(hexA, hexB) {
  const a = parseHexColor(hexA);
  const b = parseHexColor(hexB);
  if (!a || !b) return 1;
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function adjustGlyphForContrast(accentHex, effectiveBgHex, isLight, minContrast = 4.6) {
  const fg = parseHexColor(accentHex);
  const bg = parseHexColor(effectiveBgHex);
  if (!fg || !bg) return accentHex;
  if (contrastRatio(accentHex, effectiveBgHex) >= minContrast) {
    return rgbToHex(fg.r, fg.g, fg.b);
  }
  const targetHex = isLight ? "#000000" : "#ffffff";
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 18; i += 1) {
    const mid = (lo + hi) / 2;
    const candidate = mixHexColors(targetHex, accentHex, mid);
    if (contrastRatio(candidate, effectiveBgHex) >= minContrast) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return mixHexColors(targetHex, accentHex, hi);
}

export function resolveTabTrailingSlot(pill, options = {}) {
  const hovered = Boolean(options?.hovered ?? pill?.hovered);
  if (hovered) return { kind: "close" };
  const isPinned = pill?.zone === "pinned";
  const dormant = Boolean(isPinned && pill?.dormant);
  const paneCount = Math.max(
    Array.isArray(pill?.splitPanes) ? pill.splitPanes.length : 0,
    Number(pill?.paneCount) || 1,
  );
  const isMultiPane = pill?.kind === "session" && paneCount > 1;
  const status = isAttentionStatus(pill?.status) ? pill.status : null;
  if (!isMultiPane && !dormant && status) {
    return { kind: "status", status };
  }
  // A Pinned Item whose slot no status owns shows a muted pin marker at rest, even when
  // focused, because its hover action (unpin) is the same either way.
  if (isPinned) {
    return { kind: "pin" };
  }
  if (pill?.focused) {
    return { kind: "close" };
  }
  return { kind: "empty" };
}

export function resolveDockPillVisuals(pill, theme = {}, options = {}) {
  const t = theme && typeof theme === "object" ? theme : {};
  const light = isLightTheme(t);
  const focused = Boolean(pill?.focused);
  const hovered = Boolean(options?.hovered ?? pill?.hovered);
  const multiRow = Boolean(options?.multiRow);
  const isPinned = pill?.zone === "pinned";
  const dormant = Boolean(isPinned && pill?.dormant);

  const accentHex = resolveAccentHex(pill?.accentKey, t);
  // Matches left sidebar Workspace Spine (`sidebar-tree.js`): calm restrained Workspace tone.
  const spineColor = hexAlpha(accentHex, light ? "66" : "4d");

  const chrome = t.chrome ?? t.background ?? (light ? "#f1f3f7" : "#16181e");
  const background = t.background ?? (light ? "#ffffff" : "#111319");
  const hover = t.hover ?? (light ? "#0000000d" : "#ffffff0e");
  const border = t.border ?? (light ? "#00000017" : "#ffffff18");
  const rightHairlineColor = hexAlpha(border, light ? "d9" : "c8");
  const fgColor = t.foreground ?? (light ? "#171a22" : "#ecedef");
  const mutedColor = t.muted ?? (light ? "#464e60" : "#aab3c4");
  const dimColor = t.dim ?? (light ? "#576074" : "#8c95a8");

  if (focused) {
    const effectiveBg = compositeOver(background, chrome);
    const textColor = adjustGlyphForContrast(fgColor, effectiveBg, light, 4.5);
    const barHeightPx = multiRow ? 2.5 : 2;
    return {
      accentHex,
      spineColor,
      bg: background,
      borderColor: null,
      borderWidthPx: 0,
      rightHairlineColor,
      bottomBorderColor: null,
      barColor: accentHex,
      barHeightPx,
      activeBarHeightPx: barHeightPx,
      barInsetPx: 0,
      barTopRadiusPx: 0,
      textColor,
      fontMedium: true,
      iconColor: textColor,
      folderIconColor: adjustGlyphForContrast(accentHex, effectiveBg, light, 4.5),
      dormant: false,
    };
  }

  if (hovered) {
    const railAlpha = dormant
      ? light
        ? VARIANT_A_RAIL_ALPHA.lightDormantHover
        : VARIANT_A_RAIL_ALPHA.darkDormantHover
      : light
        ? VARIANT_A_RAIL_ALPHA.lightHover
        : VARIANT_A_RAIL_ALPHA.darkHover;
    const effectiveBg = compositeOver(hover, chrome);
    const textColor = adjustGlyphForContrast(dormant ? mutedColor : fgColor, effectiveBg, light, 4.5);
    return {
      accentHex,
      spineColor,
      bg: hover,
      borderColor: null,
      borderWidthPx: 0,
      rightHairlineColor,
      bottomBorderColor: null,
      barColor: hexAlpha(accentHex, railAlpha),
      barHeightPx: 2,
      activeBarHeightPx: 2,
      barInsetPx: 4,
      barTopRadiusPx: RADIUS.sm,
      textColor,
      fontMedium: false,
      iconColor: textColor,
      folderIconColor: dormant
        ? adjustGlyphForContrast(mixHexColors(accentHex, dimColor, 0.55), effectiveBg, light, 4.5)
        : adjustGlyphForContrast(accentHex, effectiveBg, light, 4.5),
      dormant,
    };
  }

  const railAlpha = dormant
    ? light
      ? VARIANT_A_RAIL_ALPHA.lightDormantRest
      : VARIANT_A_RAIL_ALPHA.darkDormantRest
    : light
      ? VARIANT_A_RAIL_ALPHA.lightRest
      : VARIANT_A_RAIL_ALPHA.darkRest;
  const textColor = adjustGlyphForContrast(dormant ? dimColor : mutedColor, chrome, light, 4.5);

  return {
    accentHex,
    spineColor,
    bg: null,
    borderColor: null,
    borderWidthPx: 0,
    rightHairlineColor,
    bottomBorderColor: null,
    barColor: hexAlpha(accentHex, railAlpha),
    barHeightPx: 2,
    activeBarHeightPx: 2,
    barInsetPx: 4,
    barTopRadiusPx: RADIUS.sm,
    textColor,
    fontMedium: false,
    iconColor: textColor,
    folderIconColor: dormant
      ? adjustGlyphForContrast(mixHexColors(accentHex, dimColor, 0.5), chrome, light, 4.5)
      : adjustGlyphForContrast(accentHex, chrome, light, 4.5),
    dormant,
  };
}

export function resolvePillHoverActionSurface(pill, theme = {}) {
  const t = theme && typeof theme === "object" ? theme : {};
  const light = isLightTheme(t);
  const hoverBg = t.hover ?? (light ? "#0000000f" : "#ffffff14");

  return {
    btnHoverBg: pill?.focused ? hoverBg : (t.selected ?? t.raised ?? hoverBg),
  };
}
